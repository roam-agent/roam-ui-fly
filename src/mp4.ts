/**
 * roam-ui-fly — MP4 export.
 *
 * Turns a built narrated film into a real video file:
 *   1. captures one headless frame per slide (see frames.ts),
 *   2. muxes the frames, the per-slide narration clips (delayed to each
 *      slide's start time) and the ducked procedural music loop into an
 *      H.264/AAC MP4 with ffmpeg.
 *
 * Cross-platform: `ffmpeg`/`ffmpeg.exe` is resolved from PATH. macOS `say`
 * clips are .m4a whose `chnl` box ffmpeg refuses, so on darwin they are
 * transcoded to WAV with `afconvert` first (Windows SAPI clips are already
 * WAV and are used as-is).
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { renderSlideFrames } from "./frames.ts";

const execFileP = promisify(execFile);

const FFMPEG = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
const AFCONVERT = "afconvert";

/** Tail padding after a slide's narration ends, matching the HTML film's pace. */
const SLIDE_TAIL_SECONDS = 0.5;
/** Slides without narration hold this long (same time-box as the HTML player). */
const SILENT_SLIDE_SECONDS = 4;
const FPS = 30;

export async function isFfmpegAvailable(): Promise<boolean> {
  try {
    await execFileP(FFMPEG, ["-version"], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export interface Mp4Slide {
  /** Absolute path of this slide's narration clip, or null when silent. */
  audioFile: string | null;
  /** Measured clip duration in seconds (0 for silent slides). */
  audioDuration: number;
}

export interface Mp4Options {
  /** Artifact directory — index.html and assets/ live here. */
  dir: string;
  /** Full document produced by buildVideo (contains the render-mode script). */
  videoHtml: string;
  slides: Mp4Slide[];
  /** Absolute path of the procedural music loop, or null. */
  musicFile: string | null;
  width: number;
  height: number;
  /** Absolute output path (…/video.mp4). */
  outFile: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export interface Mp4Result {
  file: string;
  seconds: number;
  width: number;
  height: number;
}

/** Slide hold time in seconds, with tail padding after the narration. */
function slideSeconds(slide: Mp4Slide): number {
  if (slide.audioFile && slide.audioDuration > 0) {
    return Math.max(1, slide.audioDuration + SLIDE_TAIL_SECONDS);
  }
  return SILENT_SLIDE_SECONDS;
}

/**
 * Prepare a narration clip for muxing. ffmpeg cannot read macOS `say` m4a
 * output (`chnl` box v1), so on darwin transcode to a temp WAV next to the
 * output; Windows clips are already WAV.
 */
async function muxableClip(src: string, tmpDir: string, index: number): Promise<string> {
  if (process.platform !== "darwin" || src.toLowerCase().endsWith(".wav")) {
    return src;
  }
  const wav = join(tmpDir, `mux-${index}.wav`);
  await execFileP(AFCONVERT, ["-f", "WAVE", "-d", "LEI16", "-b", "16", src, wav], {
    timeout: 30000,
  });
  return wav;
}

/** ffmpeg aformat chain so every amix branch agrees on rate/layout. */
const AFORMAT = "aformat=sample_rates=44100:channel_layouts=stereo";

function buildFfmpegArgs(
  pngs: string[],
  slides: Mp4Slide[],
  clips: Array<{ slide: number; file: string }>,
  musicFile: string | null,
  total: number,
  width: number,
  height: number,
  outFile: string,
): string[] {
  const args: string[] = ["-hide_banner", "-loglevel", "error"];

  // Video: one looping image input per slide, held for its duration.
  const durations = slides.map(slideSeconds);
  pngs.forEach((png, i) => {
    args.push("-loop", "1", "-t", durations[i].toFixed(3), "-i", png);
  });
  // Audio: narration clips, then the music loop (looped to the full length).
  for (const clip of clips) {
    args.push("-i", clip.file);
  }
  if (musicFile) {
    args.push("-stream_loop", "-1", "-i", musicFile);
  }

  const filter: string[] = [];
  const n = pngs.length;
  filter.push(
    `${pngs.map((_, i) => `[${i}:v]`).join("")}concat=n=${n}:v=1:a=0,` +
      // Electron may capture at Retina scale / slightly off-viewport sizes:
      // normalize every frame to the exact stage size.
      `scale=${width}:${height}:force_original_aspect_ratio=increase,` +
      `crop=${width}:${height},fps=${FPS},format=yuv420p[v]`,
  );

  // Start time of each slide = sum of previous hold times, in ms.
  const starts: number[] = [];
  let acc = 0;
  for (const d of durations) {
    starts.push(Math.round(acc * 1000));
    acc += d;
  }

  const mixBranches: string[] = [];
  clips.forEach((clip, k) => {
    const input = n + k;
    const delay = starts[clip.slide];
    const label = `c${clip.slide}`;
    filter.push(`[${input}:a]${AFORMAT},adelay=${delay}|${delay}[${label}]`);
    mixBranches.push(`[${label}]`);
  });

  let audioOut: string | null = null;
  const musicPos = musicFile ? n + clips.length : -1;
  if (mixBranches.length > 0 || musicPos >= 0) {
    if (musicPos >= 0) {
      filter.push(`[${musicPos}:a]${AFORMAT},atrim=0:${total.toFixed(3)},volume=0.22[mus]`);
      mixBranches.push("[mus]");
    }
    // amix runs for the longest branch (music trimmed to total, or last clip end).
    filter.push(`${mixBranches.join("")}amix=inputs=${mixBranches.length}:normalize=0[aout]`);
    audioOut = "[aout]";
  }

  args.push("-filter_complex", filter.join(";"));
  args.push("-map", "[v]");
  if (audioOut) args.push("-map", audioOut);
  args.push(
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "20",
    "-pix_fmt", "yuv420p",
  );
  if (audioOut) args.push("-c:a", "aac", "-b:a", "160k");
  args.push("-movflags", "+faststart", "-y", outFile);
  return args;
}

/**
 * Export the film as an MP4. Throws when a render step fails; callers should
 * catch and surface the message as a warning (the HTML artifact is unaffected).
 */
export async function exportMp4(opts: Mp4Options): Promise<Mp4Result> {
  const { dir, videoHtml, slides, width, height, outFile } = opts;
  if (slides.length === 0) throw new Error("no slides to render");
  const progress = opts.onProgress ?? (() => {});

  // ---- 1. capture one frame per slide ------------------------------------
  const frames = await renderSlideFrames({
    dir,
    html: videoHtml,
    count: slides.length,
    width,
    height,
    format: "png",
    signal: opts.signal,
    onProgress: progress,
  });

  let total = 0;
  try {
    // ---- 2. make narration clips muxable, then mux ------------------------
    const clips: Array<{ slide: number; file: string }> = [];
    for (let i = 0; i < slides.length; i++) {
      if (opts.signal?.aborted) throw new Error("Cancelled");
      const sl = slides[i];
      if (!sl.audioFile || sl.audioDuration <= 0) continue;
      // Temp WAVs land in .render/, which frames.cleanup() already removes.
      const file = await muxableClip(sl.audioFile, join(dir, ".render"), i);
      clips.push({ slide: i, file });
    }

    total = slides.reduce((sum, sl) => sum + slideSeconds(sl), 0);
    const args = buildFfmpegArgs(frames.files, slides, clips, opts.musicFile, total, width, height, outFile);
    progress("Muxing video.mp4 with ffmpeg...");
    await execFileP(FFMPEG, args, {
      timeout: 600000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  } finally {
    await frames.cleanup();
  }

  return { file: outFile, seconds: Math.round(total * 100) / 100, width, height };
}
