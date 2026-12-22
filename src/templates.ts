/**
 * Self-contained HTML builders for the three artifact kinds.
 *
 * Every builder returns a complete document (inline CSS/JS, no external
 * resources) with `<html lang>` set to the resolved language and all chrome
 * strings localized via locale.uiStringsFor.
 */

import type { UiStrings } from "./locale.ts";
import { slideCounter } from "./locale.ts";
import type { SfxSet } from "./music.ts";

/** Optional generated media layered onto an artifact. */
export interface Extras {
  /** Relative path of the background-music loop, or null. */
  music: string | null;
  /** Relative paths of generated UI sound effects, or null. */
  sfx: SfxSet | null;
}

export interface SlideInput {
  title?: string;
  /** Slide body HTML. */
  html: string;
  /** Optional narration text; audio clip relative path when synthesized. */
  narration?: string;
  audio?: string | null;
  audioDuration?: number;
}

export interface BuildOptions {
  title: string;
  language: string; // normalized BCP-47 tag
  width: number;
  height: number;
  strings: UiStrings;
}

/** Escape a string for safe embedding inside a JSON literal in <script>. */
function jsJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** Shared JS: lazy SFX bank + one-shot player. */
function sfxJs(sfx: SfxSet | null): string {
  return `var SFX = ${jsJson(sfx)};
var sfxBank = {};
function sfx(name) {
  if (!SFX || !SFX[name]) return;
  var a = sfxBank[name];
  if (!a) { a = sfxBank[name] = new Audio(SFX[name]); a.preload = "auto"; }
  a.currentTime = 0;
  a.play().catch(function () {});
}`;
}

/** Shared JS: lazy looping background music with narration ducking. */
function musicJs(music: string | null, volume = 0.28): string {
  return `var MUSIC_URL = ${jsJson(music)};
var MUSIC_VOL = ${volume};
var musicEl = null;
function musicStart() {
  if (!MUSIC_URL || musicEl) return;
  musicEl = new Audio(MUSIC_URL);
  musicEl.loop = true;
  musicEl.volume = MUSIC_VOL;
  musicEl.play().catch(function () {});
}
function musicDuck(on) { if (musicEl) musicEl.volume = on ? 0.07 : MUSIC_VOL; }`;
}
function htmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function baseCss(opts: BuildOptions, extra = ""): string {
  return `
:root {
  --w: ${opts.width}px;
  --h: ${opts.height}px;
  --bg: #0f1115;
  --panel: #171a21;
  --fg: #e8eaf0;
  --muted: #9aa3b2;
  --accent: #4f8cff;
  --accent-2: #7c5cff;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { height: 100%; }
body {
  background: radial-gradient(1200px 800px at 70% -10%, #1c2233 0%, var(--bg) 55%);
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue",
    "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}
${extra}`;
}

/* ---------------------------------------------------------------- prototype */

export function buildPrototype(
  opts: BuildOptions,
  bodyHtml: string,
  narration: { audio: string; duration: number } | null,
  extras: Extras = { music: null, sfx: null },
): string {
  const s = opts.strings;
  const complete = /^\s*<!doctype html|^\s*<html/i.test(bodyHtml);
  if (complete) {
    // Caller supplied a full document: only ensure lang if missing.
    if (/<html[^>]*\slang=/i.test(bodyHtml)) return bodyHtml;
    return bodyHtml.replace(/<html/i, `<html lang="${htmlEscape(opts.language)}"`);
  }

  const mediaButtons =
    (narration
      ? `<button id="uf-narration" class="uf-narration" title="${htmlEscape(s.listen)}">
           <span class="uf-icon">🔊</span><span>${htmlEscape(s.listen)}</span>
         </button>
         <audio id="uf-audio" src="${htmlEscape(narration.audio)}" preload="auto"></audio>`
      : "") +
    (extras.music
      ? `<button id="uf-music" class="uf-narration uf-music" title="${htmlEscape(s.music)}">
           <span class="uf-icon">🎵</span><span>${htmlEscape(s.music)}</span>
         </button>`
      : "");

  return `<!DOCTYPE html>
<html lang="${htmlEscape(opts.language)}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${htmlEscape(opts.title)}</title>
<style>${baseCss(opts, `
  .uf-stage { width: min(100vw, var(--w)); min-height: 100vh; margin: 0 auto; padding: 24px; }
  .uf-narration {
    position: fixed; right: 18px; bottom: 18px; z-index: 50;
    display: inline-flex; align-items: center; gap: 8px;
    padding: 10px 16px; border: 1px solid #2c3342; border-radius: 999px;
    background: rgba(23, 26, 33, 0.92); color: var(--fg); font-size: 14px;
    cursor: pointer; backdrop-filter: blur(8px);
  }
  .uf-narration:hover { border-color: var(--accent); }
  .uf-narration.playing { border-color: var(--accent); color: var(--accent); }
  .uf-music { right: 18px; bottom: 74px; }
  .uf-music.playing { border-color: var(--accent-2); color: var(--accent-2); }
`)}</style>
</head>
<body>
<div class="uf-stage">
${bodyHtml}
</div>
${mediaButtons}
<script>
${sfxJs(extras.sfx)}
${musicJs(extras.music)}
(function () {
  var musicBtn = document.getElementById("uf-music");
  if (musicBtn) {
    musicBtn.addEventListener("click", function () {
      sfx("click");
      if (!musicEl) { musicStart(); musicBtn.classList.add("playing"); return; }
      if (musicEl.paused) { musicEl.play(); musicBtn.classList.add("playing"); }
      else { musicEl.pause(); musicBtn.classList.remove("playing"); }
    });
  }
  var btn = document.getElementById("uf-narration");
  var audio = document.getElementById("uf-audio");
  if (!btn || !audio) return;
  btn.addEventListener("click", function () {
    sfx("click");
    if (audio.paused) { audio.play(); } else { audio.pause(); }
  });
  audio.addEventListener("play", function () { btn.classList.add("playing"); musicDuck(true); });
  audio.addEventListener("pause", function () { btn.classList.remove("playing"); musicDuck(false); });
  audio.addEventListener("ended", function () { btn.classList.remove("playing"); musicDuck(false); });
})();
</script>
</body>
</html>`;
}

/* ------------------------------------------------------------------- slides */

export function buildSlides(
  opts: BuildOptions,
  slides: SlideInput[],
  extras: Extras = { music: null, sfx: null },
): string {
  const s = opts.strings;
  const data = slides.map((sl, i) => ({
    title: sl.title ?? null,
    html: sl.html,
    audio: sl.audio ?? null,
    counter: slideCounter(s, i + 1, slides.length),
  }));

  return `<!DOCTYPE html>
<html lang="${htmlEscape(opts.language)}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${htmlEscape(opts.title)}</title>
<style>${baseCss(opts, `
  .uf-deck { position: relative; width: 100vw; height: 100vh; overflow: hidden; }
  .uf-slide {
    position: absolute; inset: 0; display: none;
    width: min(100vw, var(--w)); height: min(100vh, var(--h));
    margin: auto; padding: 56px 64px; overflow: auto;
    animation: uf-in 260ms ease;
  }
  .uf-slide.active { display: block; }
  .uf-slide h1.slide-title {
    font-size: 40px; margin-bottom: 28px; letter-spacing: -0.5px;
    background: linear-gradient(90deg, var(--fg), #b9c4ff);
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  @keyframes uf-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
  /* Static render mode (headless screenshot capture): no motion, no chrome. */
  body.uf-render .uf-slide.active { animation: none; }
  body.uf-render .uf-bar, body.uf-render .uf-hint { display: none !important; }
  .uf-slide :is(h1, h2, h3) { color: var(--fg); margin: 0.6em 0 0.4em; }
  .uf-slide p, .uf-slide li { color: #c7cdd9; font-size: 20px; line-height: 1.65; }
  .uf-slide ul, .uf-slide ol { padding-left: 1.3em; margin: 0.4em 0; }
  .uf-slide a { color: var(--accent); }
  .uf-slide code {
    background: #222839; padding: 2px 7px; border-radius: 6px;
    font-size: 0.85em; color: #a9c1ff;
  }
  .uf-slide pre {
    background: #131722; border: 1px solid #262d3f; border-radius: 12px;
    padding: 18px; overflow: auto; margin: 0.8em 0;
  }
  .uf-slide pre code { background: none; padding: 0; color: #cdd6e4; }
  .uf-slide table { border-collapse: collapse; margin: 0.8em 0; width: 100%; }
  .uf-slide th, .uf-slide td { border: 1px solid #2b3247; padding: 10px 14px; text-align: left; }
  .uf-slide th { background: #1a1f2d; }

  .uf-bar {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 40;
    display: flex; align-items: center; gap: 14px;
    padding: 12px 20px; background: rgba(15, 17, 21, 0.88);
    border-top: 1px solid #222839; backdrop-filter: blur(10px);
    font-size: 13px; color: var(--muted);
  }
  .uf-bar button {
    background: #1c2233; color: var(--fg); border: 1px solid #2c3342;
    border-radius: 8px; padding: 7px 14px; font-size: 13px; cursor: pointer;
  }
  .uf-bar button:hover { border-color: var(--accent); color: var(--accent); }
  .uf-bar button:disabled { opacity: 0.35; cursor: default; }
  .uf-progress { flex: 1; height: 4px; background: #232a3b; border-radius: 2px; overflow: hidden; }
  .uf-progress > div { height: 100%; background: linear-gradient(90deg, var(--accent), var(--accent-2)); transition: width 240ms ease; }
  .uf-speak { display: inline-flex; align-items: center; gap: 6px; }
  .uf-hint { position: fixed; top: 14px; right: 18px; color: #39415a; font-size: 12px; z-index: 40; }
`)}</style>
</head>
<body>
<div class="uf-deck" id="deck"></div>
<div class="uf-hint">← →</div>
<div class="uf-bar">
  <button id="uf-prev">${htmlEscape(s.prev)}</button>
  <button id="uf-next">${htmlEscape(s.next)}</button>
  <button id="uf-speak" class="uf-speak" hidden>🔊 <span>${htmlEscape(s.listen)}</span></button>
  <span id="uf-counter"></span>
  <div class="uf-progress"><div id="uf-progress"></div></div>
</div>
<audio id="uf-audio" preload="auto"></audio>
<script>
${sfxJs(extras.sfx)}
${musicJs(extras.music)}
// Background music may only start after a user gesture.
document.addEventListener("click", function once() { musicStart(); document.removeEventListener("click", once); });
document.addEventListener("keydown", function once() { musicStart(); document.removeEventListener("keydown", once); });
var SLIDES = ${jsJson(data)};
var strings = ${jsJson({ listen: s.listen })};
var index = 0;

// Static render mode: a build-time-injected slide index (window.__UF_RENDER_SLIDE__)
// shows exactly that slide with no chrome, so a headless screenshot can capture it.
var RENDER_SLIDE = (function () {
  if (typeof window.__UF_RENDER_SLIDE__ === "number") return window.__UF_RENDER_SLIDE__;
  var m = /[?&]uf-render=(\\d+)/.exec(location.search);
  return m ? parseInt(m[1], 10) : null;
})();

var deck = document.getElementById("deck");
SLIDES.forEach(function (sl, i) {
  var el = document.createElement("section");
  el.className = "uf-slide";
  // Skip the injected title when the body already carries its own heading —
  // otherwise the slide renders the title twice.
  var hasHeading = /<h[1-3][\s>]/i.test(sl.html);
  el.innerHTML = sl.title && !hasHeading ? '<h1 class="slide-title"></h1>' + sl.html : sl.html;
  if (sl.title && !hasHeading) el.querySelector(".slide-title").textContent = sl.title;
  deck.appendChild(el);
});

var slides = Array.prototype.slice.call(deck.children);
var audio = document.getElementById("uf-audio");
var speakBtn = document.getElementById("uf-speak");
var counter = document.getElementById("uf-counter");
var progress = document.getElementById("uf-progress");

function stopAudio() { audio.pause(); audio.removeAttribute("src"); audio.load(); }

function show(i) {
  var prev = index;
  index = Math.max(0, Math.min(SLIDES.length - 1, i));
  slides.forEach(function (el, j) { el.classList.toggle("active", j === index); });
  counter.textContent = SLIDES[index].counter;
  progress.style.width = ((index + 1) / SLIDES.length * 100) + "%";
  document.getElementById("uf-prev").disabled = index === 0;
  document.getElementById("uf-next").disabled = index === SLIDES.length - 1;
  speakBtn.hidden = !SLIDES[index].audio;
  stopAudio();
  if (index !== prev) sfx("whoosh");
}
function speak() {
  if (!SLIDES[index].audio) return;
  if (!audio.src) audio.src = SLIDES[index].audio;
  if (audio.paused) { audio.play(); } else { audio.pause(); }
}

document.getElementById("uf-prev").addEventListener("click", function () { sfx("click"); show(index - 1); });
document.getElementById("uf-next").addEventListener("click", function () { sfx("click"); show(index + 1); });
speakBtn.addEventListener("click", function () { sfx("click"); speak(); });
audio.addEventListener("ended", function () { stopAudio(); musicDuck(false); });
audio.addEventListener("play", function () { speakBtn.classList.add("playing"); musicDuck(true); });
audio.addEventListener("pause", function () { speakBtn.classList.remove("playing"); musicDuck(false); });

document.addEventListener("keydown", function (e) {
  if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); show(index + 1); }
  else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); show(index - 1); }
});

var start = parseInt(new URLSearchParams(location.search).get("s") || "1", 10) - 1;
show(isNaN(start) ? 0 : start);
if (RENDER_SLIDE !== null) {
  document.body.classList.add("uf-render");
  show(Math.max(0, Math.min(SLIDES.length - 1, RENDER_SLIDE)));
}
</script>
</body>
</html>`;
}

/* -------------------------------------------------------------------- video */

export function buildVideo(
  opts: BuildOptions,
  slides: SlideInput[],
  extras: Extras = { music: null, sfx: null },
): string {
  const s = opts.strings;
  const data = slides.map((sl, i) => ({
    title: sl.title ?? null,
    html: sl.html,
    audio: sl.audio ?? null,
    duration: sl.audioDuration ?? 0,
    counter: slideCounter(s, i + 1, slides.length),
  }));

  return `<!DOCTYPE html>
<html lang="${htmlEscape(opts.language)}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${htmlEscape(opts.title)}</title>
<style>${baseCss(opts, `
  .uf-film { position: relative; width: 100vw; height: 100vh; overflow: hidden; background: #000; }
  .uf-slide {
    position: absolute; inset: 0; display: none; margin: auto;
    width: min(100vw, var(--w)); height: min(100vh, var(--h));
    padding: 56px 64px; overflow: hidden;
    background: radial-gradient(1200px 800px at 70% -10%, #1c2233 0%, var(--bg) 55%);
  }
  .uf-slide.active { display: block; animation: uf-in 320ms ease; }
  .uf-slide h1.slide-title {
    font-size: 44px; margin-bottom: 28px; letter-spacing: -0.5px;
    background: linear-gradient(90deg, var(--fg), #b9c4ff);
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  @keyframes uf-in { from { opacity: 0; transform: scale(0.985); } to { opacity: 1; transform: none; } }
  /* Static render mode (headless screenshot capture): no motion, no chrome. */
  body.uf-render .uf-slide.active { animation: none; }
  body.uf-render .uf-overlay, body.uf-render .uf-controls { display: none !important; }
  .uf-slide :is(h1, h2, h3) { color: var(--fg); margin: 0.6em 0 0.4em; }
  .uf-slide p, .uf-slide li { color: #c7cdd9; font-size: 21px; line-height: 1.65; }
  .uf-slide ul, .uf-slide ol { padding-left: 1.3em; margin: 0.4em 0; }
  .uf-slide a { color: var(--accent); }
  .uf-slide code { background: #222839; padding: 2px 7px; border-radius: 6px; font-size: 0.85em; color: #a9c1ff; }
  .uf-slide pre { background: #131722; border: 1px solid #262d3f; border-radius: 12px; padding: 18px; overflow: auto; margin: 0.8em 0; }
  .uf-slide pre code { background: none; padding: 0; color: #cdd6e4; }

  .uf-overlay {
    position: absolute; inset: 0; z-index: 60; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 10px;
    background: rgba(8, 10, 14, 0.72); backdrop-filter: blur(6px); cursor: pointer;
  }
  .uf-overlay[hidden] { display: none; }
  .uf-overlay .uf-play {
    width: 92px; height: 92px; border-radius: 50%;
    border: 2px solid var(--accent); background: rgba(79, 140, 255, 0.14);
    color: var(--accent); font-size: 34px; display: flex; align-items: center; justify-content: center;
  }
  .uf-overlay .uf-play:hover { background: rgba(79, 140, 255, 0.28); }
  .uf-overlay .uf-hint2 { color: var(--muted); font-size: 15px; }
  .uf-overlay .uf-title { color: var(--fg); font-size: 22px; margin-bottom: 8px; }

  .uf-controls {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 50;
    display: flex; align-items: center; gap: 14px; padding: 12px 20px;
    background: rgba(10, 12, 17, 0.85); border-top: 1px solid #1d2333;
    backdrop-filter: blur(10px); font-size: 13px; color: var(--muted);
    opacity: 0; transition: opacity 200ms ease; pointer-events: none;
  }
  .uf-film:hover .uf-controls, .uf-controls:focus-within { opacity: 1; pointer-events: auto; }
  .uf-controls button {
    background: #1c2233; color: var(--fg); border: 1px solid #2c3342;
    border-radius: 8px; padding: 7px 14px; font-size: 13px; cursor: pointer;
  }
  .uf-controls button:hover { border-color: var(--accent); color: var(--accent); }
  .uf-progress { flex: 1; height: 4px; background: #232a3b; border-radius: 2px; overflow: hidden; }
  .uf-progress > div { height: 100%; width: 0; background: linear-gradient(90deg, var(--accent), var(--accent-2)); }
`)}</style>
</head>
<body>
<div class="uf-film" id="film"></div>

<div class="uf-overlay" id="overlay">
  <div class="uf-title"></div>
  <div class="uf-play">▶</div>
  <div class="uf-hint2"></div>
</div>

<div class="uf-controls" id="controls" hidden>
  <button id="uf-replay"></button>
  <button id="uf-toggle"></button>
  <span id="uf-counter"></span>
  <div class="uf-progress"><div id="uf-progress"></div></div>
</div>

<audio id="uf-audio" preload="auto"></audio>
<script>
${sfxJs(extras.sfx)}
${musicJs(extras.music, 0.22)}
var SLIDES = ${jsJson(data)};
var strings = ${jsJson({ play: s.play, pause: s.pause, replay: s.replay, playHint: s.playHint })};
var index = 0, playing = false, currentSrc = null;

// Static render mode: a build-time-injected index (window.__UF_RENDER_SLIDE__)
// or a ?uf-render=N query param shows exactly that slide with no chrome, so a
// headless screenshot can capture one film frame.
var RENDER_SLIDE = (function () {
  if (typeof window.__UF_RENDER_SLIDE__ === "number") return window.__UF_RENDER_SLIDE__;
  var m = /[?&]uf-render=(\\d+)/.exec(location.search);
  return m ? parseInt(m[1], 10) : null;
})();

var film = document.getElementById("film");
SLIDES.forEach(function (sl) {
  var el = document.createElement("section");
  el.className = "uf-slide";
  // Skip the injected title when the body already carries its own heading —
  // otherwise the slide renders the title twice.
  var hasHeading = /<h[1-3][\s>]/i.test(sl.html);
  el.innerHTML = sl.title && !hasHeading ? '<h1 class="slide-title"></h1>' + sl.html : sl.html;
  if (sl.title && !hasHeading) el.querySelector(".slide-title").textContent = sl.title;
  film.appendChild(el);
});
var slides = Array.prototype.slice.call(film.children);

var overlay = document.getElementById("overlay");
overlay.querySelector(".uf-title").textContent = document.title;
overlay.querySelector(".uf-hint2").textContent = strings.playHint;
var controls = document.getElementById("controls");
var replayBtn = document.getElementById("uf-replay");
var toggleBtn = document.getElementById("uf-toggle");
var counter = document.getElementById("uf-counter");
var progress = document.getElementById("uf-progress");
var audio = document.getElementById("uf-audio");
var slideTimer = null, slideToken = 0;
function clearSlideTimer() { if (slideTimer) { clearTimeout(slideTimer); slideTimer = null; } }

function render(i) {
  var changed = i !== index;
  index = Math.max(0, Math.min(SLIDES.length - 1, i));
  slides.forEach(function (el, j) { el.classList.toggle("active", j === index); });
  counter.textContent = SLIDES[index].counter;
  progress.style.width = ((index + 1) / SLIDES.length * 100) + "%";
  toggleBtn.textContent = playing ? strings.pause : strings.play;
  if (changed && playing) sfx("whoosh");
}
function startAudio() {
  clearSlideTimer();
  var sl = SLIDES[index];
  var token = ++slideToken;
  var watchdog = function (ms) {
    slideTimer = setTimeout(function () { if (playing && token === slideToken) next(); }, ms);
  };
  if (sl.audio) {
    if (currentSrc !== sl.audio) { audio.src = sl.audio; currentSrc = sl.audio; }
    musicDuck(true);
    // Watchdog: if playback is blocked or the clip errors, still advance on
    // the known duration so the film never freezes on one slide.
    watchdog(Math.max((sl.duration || 4) + 1.5, 2) * 1000);
    audio.play().catch(function () {});
  } else {
    musicDuck(false);
    // No narration: time-box the slide.
    watchdog(4000);
  }
}
function next() { if (index < SLIDES.length - 1) { render(index + 1); startAudio(); } else { stop(); } }
function stop() {
  playing = false;
  slideToken++;
  clearSlideTimer();
  audio.pause();
  musicDuck(false);
  sfx("chime");
  overlay.hidden = false;
  controls.hidden = true;
  overlay.querySelector(".uf-play").textContent = "↻";
  render(0);
  audio.removeAttribute("src"); currentSrc = null; audio.load();
}
function play() {
  playing = true;
  overlay.hidden = true;
  controls.hidden = false;
  musicStart();
  render(index);
  startAudio();
}
function toggle() { if (playing) { playing = false; slideToken++; clearSlideTimer(); audio.pause(); musicDuck(false); render(index); } else { playing = true; render(index); startAudio(); } }

overlay.addEventListener("click", function () { sfx("click"); index = 0; play(); });
replayBtn.textContent = strings.replay;
replayBtn.addEventListener("click", function () { sfx("click"); stop(); play(); });
toggleBtn.addEventListener("click", function () { sfx("click"); toggle(); });
audio.addEventListener("ended", function () { musicDuck(false); next(); });
document.addEventListener("keydown", function (e) {
  if (e.key === " ") { e.preventDefault(); if (overlay.hidden) toggle(); else { index = 0; play(); } }
  else if (e.key === "ArrowRight") { if (playing) { render(index + 1); startAudio(); } }
  else if (e.key === "ArrowLeft") { if (playing) { render(index - 1); startAudio(); } }
});

render(0);
if (RENDER_SLIDE !== null) {
  document.body.classList.add("uf-render");
  overlay.hidden = true;
  controls.hidden = true;
  playing = false;
  render(Math.max(0, Math.min(SLIDES.length - 1, RENDER_SLIDE)));
}
</script>
</body>
</html>`;
}

/* ------------------------------------------------------------- spec fallback */

/** Render a plain-text spec into a hero-style page when no HTML was supplied. */
export function specToBodyHtml(spec: string, title: string, strings: UiStrings): string {
  const paragraphs = spec
    .split(/\n{2,}/)
    .map((p) => `<p>${htmlEscape(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  return `<header style="padding:64px 0 32px">
<h1 style="font-size:44px;letter-spacing:-1px">${htmlEscape(title)}</h1>
</header>
<main style="max-width:760px;font-size:19px;line-height:1.7;color:#c7cdd9">
${paragraphs}
</main>
<footer style="margin-top:64px;color:#39415a;font-size:13px">${htmlEscape(strings.untitled)} · roam-ui-fly</footer>`;
}
