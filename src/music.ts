/**
 * Procedural audio generation: background-music loops and UI sound effects,
 * synthesized to 16-bit PCM WAV with zero dependencies.
 *
 * Music is seeded from the artifact title, so the same title always yields
 * the same tune. Four styles (ambient / calm / upbeat / dramatic) vary the
 * tempo, scale, and instrumentation. Everything is gentle and lo-fi by
 * design — pads, arpeggios, and soft percussion under narration.
 */

import { writeFile } from "node:fs/promises";

const SR = 22050;

/* ------------------------------------------------------------- wav writer */

async function writeWav(file: string, samples: Float32Array): Promise<void> {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  await writeFile(file, buf);
}

/* -------------------------------------------------------------- synth kit */

function addSine(
  buf: Float32Array,
  startSec: number,
  freq: number,
  durSec: number,
  gain: number,
  attackSec = 0.01,
  releaseSec = 0.05,
  bendTo?: number,
): void {
  const start = Math.floor(startSec * SR);
  const n = Math.floor(durSec * SR);
  for (let i = 0; i < n && start + i < buf.length; i++) {
    const t = i / SR;
    const env = Math.min(1, t / attackSec) * Math.min(1, (durSec - t) / releaseSec);
    const f = bendTo === undefined ? freq : freq + (bendTo - freq) * (i / n);
    buf[start + i] += Math.sin(2 * Math.PI * f * t) * gain * Math.max(0, env);
  }
}

function addTriangle(
  buf: Float32Array,
  startSec: number,
  freq: number,
  durSec: number,
  gain: number,
): void {
  const start = Math.floor(startSec * SR);
  const n = Math.floor(durSec * SR);
  for (let i = 0; i < n && start + i < buf.length; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.01) * Math.min(1, (durSec - t) / 0.04);
    const phase = (freq * t) % 1;
    const tri = phase < 0.5 ? phase * 4 - 1 : 3 - phase * 4;
    buf[start + i] += tri * gain * Math.max(0, env);
  }
}

let noiseSeed = 1;
function noise(): number {
  // Deterministic xorshift so builds are reproducible.
  noiseSeed ^= noiseSeed << 13;
  noiseSeed ^= noiseSeed >>> 17;
  noiseSeed ^= noiseSeed << 5;
  return ((noiseSeed >>> 0) % 2000) / 1000 - 1;
}

/** One-pole lowpassed noise hit (hats, whooshes, clicks). */
function addNoiseHit(
  buf: Float32Array,
  startSec: number,
  durSec: number,
  gain: number,
  cutoff: number,
): void {
  const start = Math.floor(startSec * SR);
  const n = Math.floor(durSec * SR);
  let lp = 0;
  for (let i = 0; i < n && start + i < buf.length; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.004) * Math.min(1, (durSec - t) / (durSec * 0.6));
    lp += cutoff * (noise() - lp);
    buf[start + i] += lp * gain * Math.max(0, env);
  }
}

/** Soft synth kick: pitch-dropping sine. */
function addKick(buf: Float32Array, startSec: number, gain: number): void {
  addSine(buf, startSec, 130, 0.16, gain, 0.002, 0.08, 48);
}

function normalize(buf: Float32Array, peak = 0.88): void {
  let max = 0;
  for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i]));
  if (max > 0) {
    const k = peak / max;
    for (let i = 0; i < buf.length; i++) buf[i] *= k;
  }
}

/* ---------------------------------------------------------- music styles */

export type MusicStyle = "ambient" | "calm" | "upbeat" | "dramatic";

export const MUSIC_STYLES: MusicStyle[] = ["ambient", "calm", "upbeat", "dramatic"];

interface StyleDef {
  bpm: number;
  // Semitone offsets (relative to root) for the pad chord, minor for dramatic.
  chord: number[];
  arpOctave: number;
  arpGain: number;
  padGain: number;
  kick: boolean;
  hats: boolean;
  rootHz: number;
}

const STYLES: Record<MusicStyle, StyleDef> = {
  ambient: {
    bpm: 58,
    chord: [0, 4, 7, 11], // maj7
    arpOctave: 2,
    arpGain: 0.028,
    padGain: 0.09,
    kick: false,
    hats: false,
    rootHz: 110, // A2
  },
  calm: {
    bpm: 72,
    chord: [0, 4, 7, 14], // add9
    arpOctave: 2,
    arpGain: 0.045,
    padGain: 0.07,
    kick: false,
    hats: false,
    rootHz: 98, // G2
  },
  upbeat: {
    bpm: 108,
    chord: [0, 4, 7, 12], // major
    arpOctave: 3,
    arpGain: 0.05,
    padGain: 0.05,
    kick: true,
    hats: true,
    rootHz: 130.8, // C3
  },
  dramatic: {
    bpm: 82,
    chord: [0, 3, 7, 10], // minor7
    arpOctave: 2,
    arpGain: 0.035,
    padGain: 0.09,
    kick: true,
    hats: false,
    rootHz: 87.3, // F2
  },
};

const PROGRESSION = [0, 5, -3, 7]; // I–V–vi–IV in semitones

const semitone = (root: number, n: number): number => root * Math.pow(2, n / 12);

/** Stable string hash → PRNG seed, so a title maps to a fixed tune. */
function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Render one music loop. `bars` chord bars of 4 beats each; the material is
 * written so the end lines up with the start (pad release < bar length), so
 * the file loops seamlessly.
 */
export async function generateMusic(
  file: string,
  style: MusicStyle,
  title: string,
  bars = 4,
): Promise<{ file: string; duration: number; style: MusicStyle }> {
  const def = STYLES[style];
  noiseSeed = (seedFrom(title) ^ seedFrom(style)) || 1;

  const beatSec = 60 / def.bpm;
  const barSec = beatSec * 4;
  const totalSec = barSec * bars;
  const buf = new Float32Array(Math.ceil(totalSec * SR));

  for (let bar = 0; bar < bars; bar++) {
    const barStart = bar * barSec;
    const shift = PROGRESSION[bar % PROGRESSION.length];

    // Pad: whole-bar chord, gentle attack/release that stays inside the bar.
    for (const semi of def.chord) {
      addSine(
        buf,
        barStart,
        semitone(def.rootHz, semi + shift),
        barSec * 0.98,
        def.padGain,
        barSec * 0.25,
        barSec * 0.3,
      );
      addSine(
        buf,
        barStart,
        semitone(def.rootHz, semi + shift) * 1.005, // detune warmth
        barSec * 0.98,
        def.padGain * 0.6,
        barSec * 0.3,
        barSec * 0.3,
      );
    }

    // Arpeggio: eighth notes cycling chord tones up an octave.
    const tones = [...def.chord, ...def.chord.map((s) => s + 12)];
    const eighths = 8;
    for (let e = 0; e < eighths; e++) {
      const semi = tones[(e * 2 + bar) % tones.length];
      addTriangle(
        buf,
        barStart + (e * barSec) / eighths,
        semitone(def.rootHz * def.arpOctave, semi + shift),
        Math.min(beatSec * 0.42, 0.4),
        def.arpGain,
      );
    }

    if (def.kick) {
      for (let b = 0; b < 4; b++) addKick(buf, barStart + b * beatSec, 0.22);
    }
    if (def.hats) {
      for (let b = 0; b < 8; b++) {
        addNoiseHit(buf, barStart + (b + 0.5) * beatSec * 0.5, 0.04, 0.05, 0.25);
      }
    }
  }

  normalize(buf, 0.8);
  await writeWav(file, buf);
  return { file, duration: Math.round(totalSec * 100) / 100, style };
}

/* ------------------------------------------------------------ sound effects */

export interface SfxSet {
  click: string;
  pop: string;
  chime: string;
  whoosh: string;
}

const SFX_FILES: Record<keyof SfxSet, string> = {
  click: "click.wav",
  pop: "pop.wav",
  chime: "chime.wav",
  whoosh: "whoosh.wav",
};

/** Render the four UI sound effects; returns relative paths for existing files. */
export async function generateSfx(
  dir: string,
  prefix: string,
): Promise<SfxSet> {
  noiseSeed = seedFrom("roam-ui-fly-sfx") || 1;

  const render = async (name: keyof SfxSet): Promise<void> => {
    let buf: Float32Array;
    switch (name) {
      case "click": {
        buf = new Float32Array(Math.floor(0.08 * SR));
        addNoiseHit(buf, 0, 0.03, 0.5, 0.6);
        addSine(buf, 0, 2400, 0.04, 0.25, 0.001, 0.02);
        break;
      }
      case "pop": {
        buf = new Float32Array(Math.floor(0.18 * SR));
        addSine(buf, 0, 320, 0.14, 0.5, 0.004, 0.05, 640);
        break;
      }
      case "chime": {
        buf = new Float32Array(Math.floor(1.1 * SR));
        addSine(buf, 0, 880, 0.9, 0.32, 0.005, 0.6);
        addSine(buf, 0.12, 1318.5, 0.9, 0.22, 0.005, 0.6);
        break;
      }
      case "whoosh": {
        buf = new Float32Array(Math.floor(0.5 * SR));
        addNoiseHit(buf, 0, 0.5, 0.55, 0.12);
        addNoiseHit(buf, 0.05, 0.4, 0.3, 0.3);
        break;
      }
    }
    normalize(buf, 0.85);
    await writeWav(`${dir}/${SFX_FILES[name]}`, buf);
  };

  await Promise.all((Object.keys(SFX_FILES) as Array<keyof SfxSet>).map(render));
  const out = {} as SfxSet;
  for (const k of Object.keys(SFX_FILES) as Array<keyof SfxSet>) {
    out[k] = `${prefix}/${SFX_FILES[k]}`;
  }
  return out;
}
