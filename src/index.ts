/**
 * roam-ui-fly — Roam/Pi extension.
 *
 * Registers the `ui-fly` tool: builds HTML prototypes, slide decks, and
 * narrated HTML videos with locally synthesized TTS audio (macOS `say`, Windows SAPI).
 * All chrome and narration follow the `language` parameter, which defaults
 * to the operating-system language.
 */

import { Type, type Static } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
// Tool registration goes through the Roam SDK, which re-exports the upstream
// agent SDK (defineTool, ExtensionAPI, …) with the Roam override layer.
import { defineTool, type ExtensionAPI } from "@roam-agent/roam-sdk";

import { mkdir, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

import {
  detectSystemLanguage,
  normalizeLanguage,
  uiStringsFor,
} from "./locale.ts";
import { isSayAvailable, synthesizeClip, audioExtension } from "./audio.ts";
import {
  buildPrototype,
  buildSlides,
  buildVideo,
  specToBodyHtml,
  type SlideInput,
} from "./templates.ts";
import {
  generateMusic,
  generateSfx,
  type MusicStyle,
  type SfxSet,
} from "./music.ts";
import { exportMp4, isFfmpegAvailable } from "./mp4.ts";
import { renderSlideFrames } from "./frames.ts";
import { buildPdf } from "./pdf.ts";
import { buildPptx } from "./pptx.ts";

const slideSchema = Type.Object({
  title: Type.Optional(Type.String({ description: "Slide heading" })),
  html: Type.String({ description: "Slide body HTML" }),
  narration: Type.Optional(
    Type.String({ description: "Narration text for this slide (spoken aloud)" }),
  ),
});

const paramsSchema = Type.Object({
  kind: StringEnum(["prototype", "slides", "video"] as const),
  title: Type.String({ description: "Artifact title (used for the folder name too)" }),
  language: Type.Optional(
    Type.String({
      description:
        "BCP-47 language tag (e.g. zh-Hans-CN, ja, fr-FR). Defaults to the system language. All generated text and audio follow this language.",
    }),
  ),
  html: Type.Optional(
    Type.String({
      description:
        "Complete HTML document or body fragment. For 'slides'/'video' either this or `slides` is required.",
    }),
  ),
  spec: Type.Optional(
    Type.String({
      description:
        "Plain-text description rendered into a simple page when `html` is not provided (prototype kind only).",
    }),
  ),
  slides: Type.Optional(
    Type.Array(slideSchema, {
      description: "Slides with optional per-slide narration (slides/video kinds).",
    }),
  ),
  narration: Type.Optional(
    Type.Union([Type.String(), Type.Array(Type.String())], {
      description:
        "Narration text: one string for a prototype, or an array of segments (video without per-slide narration).",
    }),
  ),
  audio: Type.Optional(
    Type.Boolean({
      description:
        "Generate TTS audio for narration (default: on when narration is present; always on for video).",
    }),
  ),
  music: Type.Optional(
    Type.Boolean({
      description:
        "Generate a procedural background-music loop (default: false; implied for video when music_style is set).",
    }),
  ),
  music_style: Type.Optional(
    StringEnum(["ambient", "calm", "upbeat", "dramatic"] as const),
  ),
  sound_effects: Type.Optional(
    Type.Boolean({
      description:
        "Generate UI sound effects (clicks, whooshes, chimes) wired into navigation (default: false).",
    }),
  ),
  mp4: Type.Optional(
    Type.Boolean({
      description:
        "Export an MP4 video file (video kind only, default: true; requires ffmpeg). Pass false to build the interactive HTML film without an MP4.",
    }),
  ),
  pdf: Type.Optional(
    Type.Boolean({
      description:
        "Also export a PDF slide deck (slides kind only; requires the ui-fly CLI).",
    }),
  ),
  pptx: Type.Optional(
    Type.Boolean({
      description:
        "Also export a PowerPoint file (slides kind only; requires the ui-fly CLI).",
    }),
  ),
  snapshots: Type.Optional(
    Type.Boolean({
      description:
        "Also save per-slide PNG captures to a snapshots/ folder (all kinds; requires the ui-fly CLI).",
    }),
  ),
  width: Type.Optional(Type.Number({ description: "Stage width in px (default 1280)" })),
  height: Type.Optional(Type.Number({ description: "Stage height in px (default 800)" })),
  open: Type.Optional(
    Type.Boolean({ description: "Additionally open the artifact in the default browser (default false). Prototypes and slides are previewed in a ui-fly Electron window; videos are not — their deliverable is the MP4 file." }),
  ),
  output_dir: Type.Optional(
    Type.String({
      description: "Base directory relative to the session cwd (default 'prototypes').",
    }),
  ),
});

type Params = Static<typeof paramsSchema>;

interface ToolDetails {
  kind: Params["kind"];
  title: string;
  directory: string;
  indexHtml: string;
  language: string;
  voice: string | null;
  slideCount: number;
  audio: Array<{ file: string; duration: number }>;
  music: { file: string; duration: number; style: MusicStyle } | null;
  soundEffects: SfxSet | null;
  mp4: { file: string; seconds: number } | null;
  pdf: { file: string; pages: number } | null;
  pptx: { file: string; slides: number } | null;
  snapshots: { dir: string; files: string[] } | null;
  warnings: string[];
}

function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || `prototype-${Date.now()}`;
}

function uniqueDir(base: string): string {
  if (!existsSync(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!existsSync(candidate)) return candidate;
  }
}

/** Collect narration segments per slide/segment index. */
function collectSegments(params: Params): string[] {
  const fromNarration = (count: number): string[] => {
    if (typeof params.narration === "string") return [params.narration];
    if (Array.isArray(params.narration)) {
      const out: string[] = [];
      for (let i = 0; i < count; i++) out.push(params.narration[i] ?? "");
      return out;
    }
    return Array.from({ length: count }, () => "");
  };

  if (params.kind === "prototype") {
    if (typeof params.narration === "string") return [params.narration];
    if (Array.isArray(params.narration)) return params.narration.slice(0, 1);
    return [];
  }
  const slideCount = params.slides?.length ?? 0;
  if (params.slides) {
    return params.slides.map(
      (sl, i) => sl.narration ?? (Array.isArray(params.narration) ? (params.narration[i] ?? "") : ""),
    );
  }
  return fromNarration(Array.isArray(params.narration) ? params.narration.length : slideCount);
}

function openInBrowser(file: string): void {
  const child =
    process.platform === "win32"
      ? // `start` is a cmd builtin; the empty title arg keeps paths with spaces working.
        spawn("cmd", ["/c", "start", "", file], { detached: true, stdio: "ignore" })
      : spawn(process.platform === "darwin" ? "open" : "xdg-open", [file], {
          detached: true,
          stdio: "ignore",
        });
  child.on("error", () => {});
  child.unref();
}

/**
 * Launch the built artifact in a ui-fly Electron window. Only prototypes and
 * slides are previewed this way; videos are file-only output (the MP4) and
 * never open a window.
 */
async function openInElectronWindow(
  file: string,
  opts: { width: number; height: number; title: string },
): Promise<boolean> {
  const bin = process.platform === "win32" ? "ui-fly.cmd" : "ui-fly";
  const args = [
    "serve",
    file,
    "--width",
    String(opts.width),
    "--height",
    String(opts.height),
    "--title",
    opts.title,
    "--quiet",
  ];
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, { detached: true, stdio: "ignore" });
    const fail = (err: Error) => {
      child.removeListener("spawn", onSpawn);
      resolvePromise(false);
    };
    const onSpawn = () => {
      child.removeListener("error", fail);
      resolvePromise(true);
    };
    child.once("error", fail);
    child.once("spawn", onSpawn);
    child.unref();
  });
}

interface ToolUpdate {
  content: Array<{ type: "text"; text: string }>;
  details: ToolDetails | undefined;
}

async function execute(
  params: Params,
  signal: AbortSignal | undefined,
  onUpdate: ((partial: ToolUpdate) => void) | undefined,
  cwd: string,
): Promise<{ text: string; details: ToolDetails }> {
  const language = normalizeLanguage(params.language ?? detectSystemLanguage());
  const strings = uiStringsFor(language);
  const width = params.width ?? 1280;
  const height = params.height ?? 800;
  const warnings: string[] = [];

  // ---- validation ------------------------------------------------------
  if (params.kind === "prototype" && !params.html && !params.spec) {
    throw new Error("prototype kind requires `html` or `spec`");
  }
  if ((params.kind === "slides" || params.kind === "video") && !params.html && !params.slides) {
    throw new Error(`${params.kind} kind requires \`slides\` or \`html\``);
  }
  if (params.kind === "video" && !params.slides) {
    throw new Error("video kind builds its player from `slides` — pass `slides` with narration");
  }

  // ---- output directory ------------------------------------------------
  const baseDir = resolve(cwd, params.output_dir ?? "prototypes");
  const dir = uniqueDir(join(baseDir, slugify(params.title)));
  const audioDir = join(dir, "assets", "audio");
  await mkdir(audioDir, { recursive: true });

  // ---- narration segments ----------------------------------------------
  const segments = collectSegments(params);
  const hasNarration = segments.some((t) => t.trim().length > 0);
  const audioEnabled = params.audio ?? (params.kind === "video" ? true : hasNarration);

  let voice: string | null = null;
  const clipMeta: Array<{ file: string; duration: number }> = [];
  const clipForIndex: Array<string | null> = segments.map(() => null);
  const durations: number[] = segments.map(() => 0);

  if (audioEnabled && hasNarration) {
    if (await isSayAvailable()) {
      for (let i = 0; i < segments.length; i++) {
        const text = segments[i];
        if (!text.trim()) continue;
        if (signal?.aborted) throw new Error("Cancelled");
        const file = join(audioDir, `seg-${i + 1}.${audioExtension()}`);
        const rel = `assets/audio/seg-${i + 1}.${audioExtension()}`;
        onUpdate?.({
          content: [
            {
              type: "text",
              text: `[${i + 1}/${segments.length}] Synthesizing audio: ${text.slice(0, 60)}`,
            },
          ],
          details: undefined,
        });
        const clip = await synthesizeClip(text, language, file, { signal });
        if (clip) {
          clipForIndex[i] = rel;
          durations[i] = clip.duration;
          clipMeta.push({ file: rel, duration: Math.round(clip.duration * 100) / 100 });
          voice = voice ?? clip.voice;
        } else {
          warnings.push(`No usable voice for segment ${i + 1}; slide plays without audio.`);
        }
      }
    } else {
      warnings.push("No TTS engine available (macOS `say` / Windows SAPI) — audio skipped, HTML built without narration.");
    }
  }

  // ---- background music + sound effects --------------------------------
  const wantMusic = params.music ?? params.music_style !== undefined;
  const musicStyle: MusicStyle = (params.music_style as MusicStyle | undefined) ?? "ambient";
  const wantSfx = params.sound_effects ?? false;

  let music: ToolDetails["music"] = null;
  let sfx: SfxSet | null = null;
  if (wantMusic || wantSfx) {
    onUpdate?.({
      content: [{ type: "text", text: "Synthesizing background music & sound effects..." }],
      details: undefined,
    });
    if (wantMusic) {
      music = await generateMusic(join(audioDir, "music.wav"), musicStyle, params.title);
    }
    if (wantSfx) {
      sfx = await generateSfx(audioDir, "assets/audio");
    }
  }
  const extras = {
    music: music ? "assets/audio/music.wav" : null,
    sfx,
  };

  // ---- build document ---------------------------------------------------
  const opts = { title: params.title, language, width, height, strings };
  let html: string;
  let slideCount = 0;

  if (params.kind === "prototype") {
    const body = params.html ?? specToBodyHtml(params.spec ?? "", params.title, strings);
    const narration =
      clipForIndex.length > 0 && clipForIndex[0]
        ? { audio: clipForIndex[0], duration: durations[0] }
        : null;
    html = buildPrototype(opts, body, narration, extras);
    slideCount = 1;
  } else if (params.kind === "slides" && !params.slides) {
    // Caller supplied a full deck document.
    html = buildPrototype(opts, params.html ?? "", null, extras);
    slideCount = 1;
  } else {
    const slides: SlideInput[] = (params.slides ?? []).map((sl, i) => ({
      title: sl.title,
      html: sl.html,
      narration: sl.narration,
      audio: clipForIndex[i],
      audioDuration: durations[i],
    }));
    html =
      params.kind === "video"
        ? buildVideo(opts, slides, extras)
        : buildSlides(opts, slides, extras);
    slideCount = slides.length;
  }

  const indexHtml = join(dir, "index.html");
  await writeFile(indexHtml, html, "utf8");

  // ---- optional MP4 export (video kind, on by default) -------------------
  let mp4: ToolDetails["mp4"] = null;
  const wantMp4 = params.mp4 ?? params.kind === "video";
  if (wantMp4 && params.kind === "video") {
    if (await isFfmpegAvailable()) {
      try {
        const mp4Slides = segments.map((_, i) => ({
          audioFile: clipForIndex[i] ? join(dir, clipForIndex[i]) : null,
          audioDuration: durations[i] ?? 0,
        }));
        const result = await exportMp4({
          dir,
          videoHtml: html,
          slides: mp4Slides,
          musicFile: extras.music ? join(dir, extras.music) : null,
          width,
          height,
          outFile: join(dir, "video.mp4"),
          signal,
          onProgress: (message) =>
            onUpdate?.({ content: [{ type: "text", text: message }], details: undefined }),
        });
        mp4 = { file: result.file, seconds: result.seconds };
      } catch (err) {
        warnings.push(`MP4 export failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      warnings.push("MP4 export skipped: ffmpeg not found on PATH.");
    }
  }

  // ---- optional PDF / PPTX export (slides kind) --------------------------
  let pdf: ToolDetails["pdf"] = null;
  let pptx: ToolDetails["pptx"] = null;
  if ((params.pdf || params.pptx) && params.kind !== "slides") {
    warnings.push("PDF/PPTX export applies to the slides kind only — ignored.");
  }
  if ((params.pdf || params.pptx) && params.kind === "slides") {
    if (params.slides && params.slides.length > 0) {
      try {
        const frames = await renderSlideFrames({
          dir,
          html,
          count: slideCount,
          width,
          height,
          format: "jpg",
          signal,
          onProgress: (message) =>
            onUpdate?.({ content: [{ type: "text", text: message }], details: undefined }),
        });
        try {
          if (params.pdf) {
            const result = await buildPdf({
              images: frames.files,
              outFile: join(dir, "slides.pdf"),
              title: params.title,
            });
            pdf = { file: result.file, pages: result.pages };
          }
          if (params.pptx) {
            const result = await buildPptx({
              images: frames.files,
              outFile: join(dir, "slides.pptx"),
              title: params.title,
            });
            pptx = { file: result.file, slides: result.slides };
          }
        } finally {
          await frames.cleanup();
        }
      } catch (err) {
        warnings.push(`PDF/PPTX export failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      warnings.push("PDF/PPTX export needs individually generated slides — skipped for a caller-supplied deck document.");
    }
  }

  // ---- optional snapshot captures (all kinds) ----------------------------
  let snapshots: ToolDetails["snapshots"] = null;
  if (params.snapshots) {
    const snapshotCount = params.kind === "prototype" ? 1 : (params.slides?.length ?? 0);
    if (snapshotCount === 0) {
      warnings.push("Snapshot capture needs individually generated slides — skipped for a caller-supplied deck document.");
    } else {
      try {
        const frames = await renderSlideFrames({
          dir,
          html,
          count: snapshotCount,
          width,
          height,
          format: "png",
          signal,
          onProgress: (message) =>
            onUpdate?.({ content: [{ type: "text", text: message }], details: undefined }),
        });
        try {
          const snapDir = join(dir, "snapshots");
          await mkdir(snapDir, { recursive: true });
          const files: string[] = [];
          for (let i = 0; i < frames.files.length; i++) {
            const name =
              params.kind === "prototype"
                ? "snapshot.png"
                : `slide-${String(i + 1).padStart(2, "0")}.png`;
            const dest = join(snapDir, name);
            await rename(frames.files[i], dest);
            files.push(dest);
          }
          snapshots = { dir: snapDir, files };
        } finally {
          await frames.cleanup();
        }
      } catch (err) {
        warnings.push(`Snapshot capture failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // Preview: prototypes and slides open in a ui-fly Electron window; videos
  // are file-only output (the MP4 above) and never open a window.
  let electronOk = false;
  if (params.kind !== "video") {
    electronOk = await openInElectronWindow(indexHtml, {
      width,
      height,
      title: params.title,
    });
    if (!electronOk) {
      warnings.push("ui-fly CLI not found — could not open the Electron preview window.");
    }
  }
  if (params.open) openInBrowser(indexHtml);

  const details: ToolDetails = {
    kind: params.kind,
    title: params.title,
    directory: dir,
    indexHtml,
    language,
    voice,
    slideCount,
    audio: clipMeta,
    music,
    soundEffects: sfx,
    mp4,
    pdf,
    pptx,
    snapshots,
    warnings,
  };

  const audioLine =
    clipMeta.length > 0
      ? `${clipMeta.length} audio clip(s), voice: ${voice} (${language})`
      : audioEnabled
        ? "no audio generated"
        : "audio disabled";
  const musicLine = music ? `background music: ${music.style}, ${music.duration}s loop` : "no music";
  const sfxLine = sfx ? "sound effects: click, pop, chime, whoosh" : "no sound effects";
  const mp4Line = mp4 ? `MP4: ${mp4.file} (${mp4.seconds}s)` : null;
  const pdfLine = pdf ? `PDF: ${pdf.file} (${pdf.pages} pages)` : null;
  const pptxLine = pptx ? `PPTX: ${pptx.file} (${pptx.slides} slides)` : null;
  const snapshotsLine = snapshots ? `Snapshots: ${snapshots.dir} (${snapshots.files.length} capture(s))` : null;
  const text = [
    `Built ${params.kind} "${params.title}" → ${indexHtml}`,
    `language: ${language}; ${slideCount} slide(s); ${audioLine}; ${musicLine}; ${sfxLine}.`,
    ...(mp4Line ? [mp4Line] : []),
    ...(pdfLine ? [pdfLine] : []),
    ...(pptxLine ? [pptxLine] : []),
    ...(snapshotsLine ? [snapshotsLine] : []),
    ...warnings.map((w) => `Warning: ${w}`),
    params.kind === "video"
      ? mp4
        ? "Videos are not previewed in Electron — the MP4 file is the deliverable."
        : "Videos are not previewed in Electron; no MP4 was produced."
      : electronOk
        ? "Opened in an Electron preview window (ui-fly serve)."
        : "ui-fly unavailable — open index.html in a browser to view.",
    params.open ? "Also opened in the default browser." : "",
  ].filter(Boolean).join("\n");

  return { text, details };
}

const uiFlyTool = defineTool({
  name: "ui-fly",
  label: "UI Fly",
  description:
    "Build an HTML artifact: an interactive prototype (kind=prototype), a slide deck " +
    "(kind=slides), or a narrated HTML video that auto-advances slides while speaking " +
    "(kind=video). Narration audio is generated locally with the macOS `say` or Windows SAPI engine. " +
    "All generated UI text and audio follow the `language` parameter, which defaults " +
    "to the system language.",
  promptSnippet:
    "Build HTML prototypes, slide decks, and narrated HTML videos with generated TTS audio, background music, and sound effects",
  promptGuidelines: [
    "Use ui-fly for any HTML mockup, click-through, slide deck, or narrated video; it scaffolds the shell, navigation, audio, and language-aware chrome.",
    "Write slide body content and narration in the language passed to ui-fly; when the user does not specify one, omit `language` and let it default to the system language.",
    "For prototype kind pass complete `html`; for slides/video pass a `slides` array with per-slide `narration` for spoken output.",
    "Video kind exports video.mp4 by default (ffmpeg required; pass `mp4: false` to build only the interactive HTML film). Videos are never previewed in a window — the MP4 file is the deliverable.",
    "Pass `pdf: true` / `pptx: true` on slides kind to additionally export slides.pdf and/or slides.pptx (ui-fly required) alongside the interactive HTML deck.",
    "Pass `snapshots: true` on any kind to additionally save PNG captures of each slide (prototype: one capture) into a snapshots/ folder.",
    "Audio is three layers, all generated in-tool: TTS narration (`audio`), a procedural background-music loop (`music` + `music_style`: ambient|calm|upbeat|dramatic), and UI sound effects (`sound_effects`). Enable them whenever the artifact should feel alive.",
    "Prototypes and slides are automatically previewed in a ui-fly Electron window (the `ui-fly` CLI must be installed); videos are not — their deliverable is the MP4 file. Pass `open` to also show the HTML in the default browser.",
  ],
  parameters: paramsSchema,

  async execute(_toolCallId, params, signal, onUpdate, ctx) {
    const { text, details } = await execute(params, signal, onUpdate, ctx.cwd);
    return { content: [{ type: "text", text }], details };
  },
});

export default function (pi: ExtensionAPI) {
  pi.registerTool(uiFlyTool);
}
