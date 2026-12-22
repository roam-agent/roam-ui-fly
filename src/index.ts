/**
 * roam-ui-fly — Roam/Pi extension.
 *
 * Registers the `prototype` tool: builds HTML prototypes, slide decks, and
 * narrated HTML videos with locally synthesized TTS audio (macOS `say`, Windows SAPI).
 * All chrome and narration follow the `language` parameter, which defaults
 * to the operating-system language.
 */

import { Type, type Static } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { mkdir, writeFile } from "node:fs/promises";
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
  width: Type.Optional(Type.Number({ description: "Stage width in px (default 1280)" })),
  height: Type.Optional(Type.Number({ description: "Stage height in px (default 800)" })),
  open: Type.Optional(
    Type.Boolean({ description: "Open the artifact in the default browser (default false)" }),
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
  const text = [
    `Built ${params.kind} "${params.title}" → ${indexHtml}`,
    `language: ${language}; ${slideCount} slide(s); ${audioLine}; ${musicLine}; ${sfxLine}.`,
    ...warnings.map((w) => `Warning: ${w}`),
    params.open ? "Opened in browser." : "Open index.html in a browser to view.",
  ].join("\n");

  return { text, details };
}

const prototypeTool = defineTool({
  name: "prototype",
  label: "Prototype",
  description:
    "Build an HTML artifact: an interactive prototype (kind=prototype), a slide deck " +
    "(kind=slides), or a narrated HTML video that auto-advances slides while speaking " +
    "(kind=video). Narration audio is generated locally with the macOS `say` or Windows SAPI engine. " +
    "All generated UI text and audio follow the `language` parameter, which defaults " +
    "to the system language.",
  promptSnippet:
    "Build HTML prototypes, slide decks, and narrated HTML videos with generated TTS audio, background music, and sound effects",
  promptGuidelines: [
    "Use prototype for any HTML mockup, click-through, slide deck, or narrated video; it scaffolds the shell, navigation, audio, and language-aware chrome.",
    "Write slide body content and narration in the language passed to prototype; when the user does not specify one, omit `language` and let it default to the system language.",
    "For prototype kind pass complete `html`; for slides/video pass a `slides` array with per-slide `narration` for spoken output.",
    "Audio is three layers, all generated in-tool: TTS narration (`audio`), a procedural background-music loop (`music` + `music_style`: ambient|calm|upbeat|dramatic), and UI sound effects (`sound_effects`). Enable them whenever the artifact should feel alive.",
  ],
  parameters: paramsSchema,

  async execute(_toolCallId, params, signal, onUpdate, ctx) {
    const { text, details } = await execute(params, signal, onUpdate, ctx.cwd);
    return { content: [{ type: "text", text }], details };
  },
});

export default function (pi: ExtensionAPI) {
  pi.registerTool(prototypeTool);
}
