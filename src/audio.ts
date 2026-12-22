/**
 * Local text-to-speech, cross-platform:
 *
 * - macOS: the built-in `say` engine (m4a output, durations via `afinfo`).
 * - Windows: SAPI via PowerShell `System.Speech` (WAV output, durations from
 *   the WAV header — parsed in pure Node).
 *
 * Voice resolution follows the requested language (see locale.voiceLocalesFor),
 * with per-locale quality preferences, neural-variant upgrades, a novelty-voice
 * blocklist for fallbacks, and a retry loop: a synthesis whose measured duration
 * is implausibly short retries the next candidate voice.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { voiceLocalesFor } from "./locale.ts";

const execFileP = promisify(execFile);

export interface Voice {
  name: string;
  locale: string; // normalized to underscores, e.g. "zh_CN"
}

export interface SynthesizedClip {
  /** Absolute path of the audio file. */
  file: string;
  /** Duration in seconds. */
  duration: number;
  voice: string;
}

/** Audio container the active engine produces (drives file naming). */
export function audioExtension(): "m4a" | "wav" {
  return process.platform === "win32" ? "wav" : "m4a";
}

/* ============================================================== engines */

interface SpeechEngine {
  available(): Promise<boolean>;
  listVoices(): Promise<Voice[]>;
  synthesize(text: string, voice: Voice, outFile: string, rate?: number): Promise<void>;
  probeDuration(file: string): Promise<number>;
}

/* ------------------------------------------------------------- macOS say */

let sayAvailable: boolean | null = null;

const macEngine: SpeechEngine = {
  async available() {
    if (sayAvailable !== null) return sayAvailable;
    try {
      // `say --version` doesn't exist on macOS; list voices instead.
      await execFileP("say", ["-v", "?"], { timeout: 5000 });
      sayAvailable = true;
    } catch {
      sayAvailable = false;
    }
    return sayAvailable;
  },

  async listVoices() {
    const { stdout } = await execFileP("say", ["-v", "?"], { timeout: 15000 });
    const voices: Voice[] = [];
    for (const line of stdout.split("\n")) {
      // Anchor on "LOCALE # sample": long names like "Tingting (Chinese (China
      // mainland))" are wider than the alignment column and get only ONE space
      // before their locale, so a \s{2,} separator silently drops them.
      const m = line.match(/^\s*(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/);
      if (m) voices.push({ name: m[1], locale: m[2] });
    }
    return voices;
  },

  async synthesize(text, voice, outFile, rate) {
    await execFileP("say", ["-r", String(rate ?? 180), "-v", voice.name, "-o", outFile, text], {
      timeout: 120000,
      killSignal: "SIGTERM",
    });
  },

  async probeDuration(file) {
    const { stdout } = await execFileP("afinfo", [file], { timeout: 10000 });
    const m = stdout.match(/estimated duration:\s*([\d.]+)/i);
    return m ? parseFloat(m[1]) : 0;
  },
};

/* ------------------------------------------- Windows SAPI (System.Speech) */

function ps(args: string[]): Promise<{ stdout: string }> {
  return execFileP("powershell", ["-NoProfile", "-NonInteractive", ...args], {
    timeout: 120000,
  });
}

/** UTF-16LE base64, the robust way to hand PowerShell a script with any quoting. */
function encodedCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** Parse a RIFF/WAV buffer: walk chunks for fmt (byteRate) and data (size). */
export function wavDurationSeconds(buf: Buffer): number {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF") return 0;
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") byteRate = buf.readUInt32LE(offset + 16); // after format(2)+channels(2)+sampleRate(4)
    else if (id === "data") {
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2); // chunks are word-aligned
  }
  return byteRate > 0 && dataSize > 0 ? dataSize / byteRate : 0;
}

const winEngine: SpeechEngine = {
  async available() {
    try {
      // Probes that System.Speech itself loads (absent on Server Core etc.).
      await ps([
        "-Command",
        "Add-Type -AssemblyName System.Speech; [System.Speech.Synthesis.SpeechSynthesizer] | Out-Null",
      ]);
      return true;
    } catch {
      return false;
    }
  },

  async listVoices() {
    const script = [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "$s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture.Name }",
      "$s.Dispose()",
    ].join("; ");
    const { stdout } = await ps(["-EncodedCommand", encodedCommand(script)]);
    const voices: Voice[] = [];
    for (const line of stdout.split("\n")) {
      // "Microsoft Huihui Desktop|zh-CN" → culture normalized to zh_CN.
      const m = line.trim().match(/^(.+?)\|([a-z]{2}(?:-[A-Za-z0-9]+)+)$/);
      if (m) voices.push({ name: m[1], locale: m[2].replace(/-/g, "_") });
    }
    return voices;
  },

  async synthesize(text, voice, outFile, rate) {
    // Escape for a PowerShell single-quoted literal.
    const safeText = text.replace(/'/g, "''");
    const safeVoice = voice.name.replace(/'/g, "''");
    const safeOut = outFile.replace(/'/g, "''");
    // Map words-per-minute (90–300, default 180) onto SAPI Rate (-10..10).
    const sapiRate = Math.max(-10, Math.min(10, Math.round(((rate ?? 180) - 180) / 12)));
    const script = [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      `$s.Rate = ${sapiRate}`,
      `$s.SelectVoice('${safeVoice}')`,
      `$s.SetOutputToWaveFile('${safeOut}')`,
      `$s.Speak('${safeText}')`,
      "$s.Dispose()",
    ].join("; ");
    await ps(["-EncodedCommand", encodedCommand(script)]);
  },

  async probeDuration(file) {
    try {
      return wavDurationSeconds(await readFile(file));
    } catch {
      return 0;
    }
  },
};

const engine: SpeechEngine = process.platform === "win32" ? winEngine : macEngine;

let voiceCache: Voice[] | null = null;

export async function isSayAvailable(): Promise<boolean> {
  return engine.available();
}

async function listVoices(): Promise<Voice[]> {
  if (voiceCache) return voiceCache;
  voiceCache = await engine.listVoices();
  return voiceCache;
}

/* ==================================================== voice preferences */

/** Quality preferences per voice locale; first installed match wins. */
const PREFERRED_VOICES: Record<string, string[]> = {
  zh_CN: ["Tingting (Chinese (China mainland))", "Tingting", "Yaoyao", "Microsoft Huihui Desktop", "Microsoft Yaoyao Desktop"],
  zh_TW: ["Meijia", "Tingting (Chinese (Taiwan))"],
  zh_HK: ["Sinji"],
  en_US: ["Samantha", "Ava", "Zoe", "Allison", "Alex", "Microsoft Zira Desktop", "Microsoft David Desktop"],
  en_GB: ["Daniel", "Kate", "Arthur", "Microsoft Hazel Desktop", "Microsoft Susan Desktop"],
  ja_JP: ["Kyoko", "Otoya", "Hattori", "Microsoft Haruka Desktop", "Microsoft Ayumi Desktop"],
  ko_KR: ["Yuna", "Sora", "Microsoft Heami Desktop"],
  fr_FR: ["Audrey", "Thomas", "Marie", "Microsoft Hortense Desktop", "Microsoft Julie Desktop"],
  fr_CA: ["Amélie", "Microsoft Sylvie Desktop"],
  de_DE: ["Anna", "Markus", "Petra", "Microsoft Katja Desktop", "Microsoft Hedda Desktop"],
  es_ES: ["Mónica", "Jorge", "Microsoft Helena Desktop", "Microsoft Pablo Desktop"],
  es_MX: ["Paulina", "Juan", "Microsoft Sabina Desktop", "Microsoft Raul Desktop"],
  it_IT: ["Alice", "Luca", "Microsoft Elsa Desktop"],
  pt_BR: ["Milena", "Luciana", "Microsoft Maria Desktop", "Microsoft Daniel Desktop"],
  pt_PT: ["Joana", "Joaquim"],
  ru_RU: ["Milena", "Yuri", "Microsoft Irina Desktop"],
};

/** Joke/persona voices: never used as fallbacks (explicit preferences may still pick them). */
const NOVELTY_VOICES =
  /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Jester|Junior|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Eddy|Flo|Grandma|Grandpa|Rocko)(\s|$)/i;

/** Match a preference entry, preferring neural-quality variants when installed. */
function findPreferred(voices: Voice[], locale: string, name: string): Voice | undefined {
  const variants = [`${name} (Premium)`, `${name} (Enhanced)`, name];
  for (const variant of variants) {
    const hit = voices.find((v) => v.locale === locale && v.name === variant);
    if (hit) return hit;
  }
  return undefined;
}

/** Candidate voices for a language, best first. */
export async function resolveVoiceCandidates(language: string): Promise<Voice[]> {
  const voices = await listVoices();
  const targets = voiceLocalesFor(language);
  const candidates: Voice[] = [];
  const seen = new Set<string>();

  const push = (v: Voice) => {
    const key = `${v.locale}:${v.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(v);
    }
  };

  for (const locale of targets) {
    for (const preferred of PREFERRED_VOICES[locale] ?? []) {
      const hit = findPreferred(voices, locale, preferred);
      if (hit) push(hit);
    }
    for (const v of voices) {
      if (v.locale === locale && !NOVELTY_VOICES.test(v.name)) push(v);
    }
  }
  // Last resort: any voice whose locale shares the primary subtag.
  const primary = targets[0]?.split("_")[0];
  if (primary) {
    for (const v of voices) {
      if (v.locale.startsWith(`${primary}_`) && !NOVELTY_VOICES.test(v.name)) push(v);
    }
  }
  return candidates;
}

/* =========================================================== synthesis */

const MIN_SECONDS_PER_CHAR = 0.02;

export interface SynthesizeOptions {
  signal?: AbortSignal;
  /** Rate passed to the engine (`say -r` words per minute; SAPI Rate is derived). */
  rate?: number;
}

/**
 * Synthesize one clip, trying candidate voices until the output duration is
 * plausible for the text length. Returns null when no voice produced audio.
 */
export async function synthesizeClip(
  text: string,
  language: string,
  outFile: string,
  options: SynthesizeOptions = {},
): Promise<SynthesizedClip | null> {
  if (!(await engine.available())) return null;
  if (!text.trim()) return null;

  const candidates = await resolveVoiceCandidates(language);
  if (candidates.length === 0) return null;

  const expectedFloor = Math.max(0.15, text.trim().length * MIN_SECONDS_PER_CHAR);
  const accept = (d: number) => d > 0.3 && d >= expectedFloor * 0.4;

  let lastError: unknown = null;
  for (const voice of candidates.slice(0, 12)) {
    if (options.signal?.aborted) return null;
    try {
      await engine.synthesize(text, voice, outFile, options.rate);
      const duration = await engine.probeDuration(outFile);
      if (accept(duration)) {
        return { file: outFile, duration, voice: voice.name };
      }
      // Too short for this text — the voice cannot actually speak it.
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  return null;
}
