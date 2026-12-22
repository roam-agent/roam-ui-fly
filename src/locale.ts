/**
 * Language detection and i18n for generated prototype chrome.
 *
 * The resolved language drives:
 *  - the `<html lang>` attribute of every generated document,
 *  - the UI strings baked into the slides/video chrome,
 *  - the TTS voice selection in audio.ts.
 */

import { execFileSync } from "node:child_process";

export interface UiStrings {
  play: string;
  pause: string;
  replay: string;
  next: string;
  prev: string;
  /** Word shown before the slide counter, e.g. "Slide 2 / 10" / "第 2 / 10 页". */
  slide: string;
  /** Suffix after the counter for languages that need one (e.g. Chinese 页). */
  slideSuffix: string;
  /** Overlay hint under the play button in video mode. */
  playHint: string;
  /** Label of the prototype narration button. */
  listen: string;
  /** Label of the background-music toggle. */
  music: string;
  /** Placeholder title for an untitled slide. */
  untitled: string;
}

const EN: UiStrings = {
  play: "Play",
  pause: "Pause",
  replay: "Replay",
  next: "Next",
  prev: "Previous",
  slide: "Slide",
  slideSuffix: "",
  playHint: "with narration",
  listen: "Listen",
  music: "Music",
  untitled: "Untitled",
};

const STRINGS: Record<string, UiStrings> = {
  en: EN,
  zh: {
    play: "播放",
    pause: "暂停",
    replay: "重新播放",
    next: "下一页",
    prev: "上一页",
    slide: "第",
    slideSuffix: "页",
    playHint: "含语音讲解",
    listen: "收听",
    music: "音乐",
    untitled: "无标题",
  },
  "zh-TW": {
    play: "播放",
    pause: "暫停",
    replay: "重新播放",
    next: "下一頁",
    prev: "上一頁",
    slide: "第",
    slideSuffix: "頁",
    playHint: "含語音講解",
    listen: "收聽",
    music: "音樂",
    untitled: "無標題",
  },
  ja: {
    play: "再生",
    pause: "一時停止",
    replay: "もう一度",
    next: "次へ",
    prev: "前へ",
    slide: "スライド",
    slideSuffix: "",
    playHint: "音声ナレーション付き",
    listen: "音声を聴く",
    music: "音楽",
    untitled: "無題",
  },
  ko: {
    play: "재생",
    pause: "일시 정지",
    replay: "다시 재생",
    next: "다음",
    prev: "이전",
    slide: "슬라이드",
    slideSuffix: "",
    playHint: "음성 낭독 포함",
    listen: "듣기",
    music: "음악",
    untitled: "제목 없음",
  },
  fr: {
    play: "Lecture",
    pause: "Pause",
    replay: "Rejouer",
    next: "Suivant",
    prev: "Précédent",
    slide: "Diapositive",
    slideSuffix: "",
    playHint: "avec narration audio",
    listen: "Écouter",
    music: "Musique",
    untitled: "Sans titre",
  },
  de: {
    play: "Abspielen",
    pause: "Pause",
    replay: "Erneut abspielen",
    next: "Weiter",
    prev: "Zurück",
    slide: "Folie",
    slideSuffix: "",
    playHint: "mit Audio-Kommentar",
    listen: "Anhören",
    music: "Musik",
    untitled: "Ohne Titel",
  },
  es: {
    play: "Reproducir",
    pause: "Pausar",
    replay: "Repetir",
    next: "Siguiente",
    prev: "Anterior",
    slide: "Diapositiva",
    slideSuffix: "",
    playHint: "con narración de audio",
    listen: "Escuchar",
    music: "Música",
    untitled: "Sin título",
  },
  it: {
    play: "Riproduci",
    pause: "Pausa",
    replay: "Riproduci di nuovo",
    next: "Avanti",
    prev: "Indietro",
    slide: "Diapositiva",
    slideSuffix: "",
    playHint: "con narrazione audio",
    listen: "Ascolta",
    music: "Musica",
    untitled: "Senza titolo",
  },
  pt: {
    play: "Reproduzir",
    pause: "Pausar",
    replay: "Repetir",
    next: "Próximo",
    prev: "Anterior",
    slide: "Slide",
    slideSuffix: "",
    playHint: "com narração em áudio",
    listen: "Ouvir",
    music: "Música",
    untitled: "Sem título",
  },
  ru: {
    play: "Воспроизвести",
    pause: "Пауза",
    replay: "Повторить",
    next: "Далее",
    prev: "Назад",
    slide: "Слайд",
    slideSuffix: "",
    playHint: "с аудио-озвучкой",
    listen: "Прослушать",
    music: "Музыка",
    untitled: "Без названия",
  },
};

/** Normalize a BCP-47-ish tag to `lang[-Script][-REGION]` casing. */
export function normalizeLanguage(tag: string): string {
  const parts = tag.trim().replace(/_/g, "-").split("-").filter(Boolean);
  if (parts.length === 0) return "en";
  const out = [parts[0].toLowerCase()];
  for (const p of parts.slice(1)) {
    if (p.length === 4) out.push(p[0].toUpperCase() + p.slice(1).toLowerCase());
    else if (p.length === 2 || /^\d{3}$/.test(p)) out.push(p.toUpperCase());
    else out.push(p);
  }
  return out.join("-");
}

/**
 * macOS scripts differ from voice locales: Simplified Chinese voices report
 * `zh_CN`, Traditional ones `zh_TW`/`zh_HK`. Map a normalized tag to the
 * ordered list of `say` voice locales that can speak it.
 */
export function voiceLocalesFor(language: string): string[] {
  const tag = normalizeLanguage(language);
  const parts = tag.split("-");
  const base = parts[0];
  let script: string | undefined;
  let region: string | undefined;
  for (const p of parts.slice(1)) {
    // A 4-letter subtag is a script (Hans/Hant); anything else is a region.
    if (p.length === 4 && script === undefined) script = p;
    else region = p;
  }
  if (base === "zh") {
    if (script === "Hant") return region ? [`zh_${region}`] : ["zh_TW", "zh_HK"];
    // Hans, or a bare zh / region-only tag: mainland voices first.
    const reg = region && region !== "HANS" ? region : "CN";
    return [`zh_${reg}`, "zh_CN", "zh_TW", "zh_HK"];
  }
  if (!region) return [base];
  return [`${base}_${region}`, base];
}

/** Read the OS UI language (macOS `AppleLanguages`, else `Intl`). */
/** Read the OS UI language: macOS `AppleLanguages`, Windows UI culture, else `Intl`. */
export function detectSystemLanguage(): string {
  if (process.platform === "darwin") {
    try {
      const out = execFileSync("defaults", ["read", "-g", "AppleLanguages"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = out.match(/"([^"]+)"/);
      if (m) return normalizeLanguage(m[1]);
    } catch {
      /* fall through to Intl */
    }
  }
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", "(Get-UICulture).Name"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15000 },
      );
      const tag = out.trim();
      if (tag) return normalizeLanguage(tag);
    } catch {
      /* fall through to Intl */
    }
  }
  try {
    return normalizeLanguage(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return "en";
  }
}

/** UI strings for a language, with `zh-Hant*` → `zh-TW`, primary-subtag, then `en` fallback. */
export function uiStringsFor(language: string): UiStrings {
  const tag = normalizeLanguage(language);
  const candidates = [tag];
  if (tag.startsWith("zh-Hant")) candidates.push("zh-TW");
  const primary = tag.split("-")[0];
  candidates.push(primary === "zh" && !tag.startsWith("zh-Hant") ? "zh" : primary);
  candidates.push("en");
  for (const c of candidates) {
    const hit = STRINGS[c];
    if (hit) return hit;
  }
  return EN;
}

/** `Slide 2 / 10`, `第 2 / 10 页`, ... */
export function slideCounter(strings: UiStrings, n: number, total: number): string {
  if (strings.slideSuffix) return `${strings.slide} ${n} / ${total} ${strings.slideSuffix}`;
  return `${strings.slide} ${n} / ${total}`;
}
