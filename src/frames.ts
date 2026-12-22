/**
 * roam-ui-fly — headless slide-frame capture.
 *
 * Writes one static render document per slide (the templates' render mode,
 * driven by an injected `window.__UF_RENDER_SLIDE__` index — ui-fly rejects
 * query strings in entry paths, so injection is the reliable channel) and
 * screenshots each with the `ui-fly` CLI. Shared by the MP4, PDF and PPTX
 * exporters.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const execFileP = promisify(execFile);

const UI_FLY = process.platform === "win32" ? "ui-fly.cmd" : "ui-fly";

/** Injection anchor: both templates declare SLIDES right after this line. */
export const RENDER_ANCHOR = "var SLIDES = ";

/** Read [width, height] from a PNG or JPEG header, without decoding pixels. */
export function imageSize(buf: Buffer): [number, number] {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return [buf.readUInt32BE(16), buf.readUInt32BE(20)]; // IHDR
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) break;
      const marker = buf[off + 1];
      const len = buf.readUInt16BE(off + 2);
      // SOF0–SOF15 carry dimensions (excluding DHT/DAC/RST markers).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return [buf.readUInt16BE(off + 7), buf.readUInt16BE(off + 5)];
      }
      off += 2 + len;
    }
  }
  throw new Error("unsupported image format");
}

export interface FrameRenderOptions {
  /** Artifact directory — index.html and assets/ live here. */
  dir: string;
  /** Full deck/film document containing the render-mode script. */
  html: string;
  /** Number of slides to capture. */
  count: number;
  width: number;
  height: number;
  /** png (lossless, for video) or jpg (smaller, for documents). */
  format: "png" | "jpg";
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export interface RenderedFrames {
  /** Absolute image paths, one per slide, in order. */
  files: string[];
  /** Removes every intermediate file created during capture. */
  cleanup: () => Promise<void>;
}

export async function renderSlideFrames(opts: FrameRenderOptions): Promise<RenderedFrames> {
  const { dir, html, count, width, height, format } = opts;
  if (count <= 0) throw new Error("no slides to render");
  const progress = opts.onProgress ?? (() => {});
  // Decks/video templates carry the anchor and get one render file per slide;
  // documents without it (e.g. a prototype page) are captured as-is, so a
  // single-frame capture still works on any HTML.
  const anchored = html.includes(RENDER_ANCHOR);

  const renderDir = join(dir, ".render");
  const shotsDir = join(renderDir, "frames");
  await mkdir(shotsDir, { recursive: true });

  const files: string[] = [];
  const renderFiles: string[] = [];
  try {
    for (let i = 0; i < count; i++) {
      if (opts.signal?.aborted) throw new Error("Cancelled");
      // Render files sit next to index.html so relative asset paths resolve.
      const renderFile = join(dir, `.render-slide-${i + 1}.html`);
      renderFiles.push(renderFile);
      await writeFile(
        renderFile,
        anchored
          ? html.replace(RENDER_ANCHOR, `window.__UF_RENDER_SLIDE__ = ${i};\n${RENDER_ANCHOR}`)
          : html,
        "utf8",
      );
      const img = join(shotsDir, `slide-${String(i + 1).padStart(2, "0")}.${format}`);
      progress(`[${i + 1}/${count}] Capturing slide frame...`);
      // ui-fly keys the encoder off --format (not the output extension),
      // so it must always be passed explicitly.
      const args = [
        "screenshot", renderFile,
        "--output", img,
        "--width", String(width),
        "--height", String(height),
        "--wait", "600",
        "--headless",
        "--quiet",
      ];
      if (format === "jpg") args.push("--format", "jpg");
      await execFileP(UI_FLY, args, { timeout: 90000, windowsHide: true });
      files.push(img);
    }
  } catch (err) {
    await cleanup();
    throw err;
  }

  async function cleanup(): Promise<void> {
    await rm(renderDir, { recursive: true, force: true }).catch(() => {});
    await Promise.all(renderFiles.map((f) => rm(f, { force: true }).catch(() => {})));
  }

  return { files, cleanup };
}
