// Smoke test for roam-ui-fly modules (run: node --experimental-strip-types test/smoke.ts)
import { detectSystemLanguage, normalizeLanguage, uiStringsFor, voiceLocalesFor, slideCounter } from "../src/locale.ts";
import { isSayAvailable, resolveVoiceCandidates, synthesizeClip, audioExtension, wavDurationSeconds } from "../src/audio.ts";
import { buildSlides, buildVideo, buildPrototype, specToBodyHtml } from "../src/templates.ts";
import { generateMusic, generateSfx } from "../src/music.ts";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
  if (!cond) failures++;
}

// ---- locale ----
const sys = detectSystemLanguage();
check("detectSystemLanguage returns a tag", /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(sys), sys);

check("normalizeLanguage zh-Hans-CN", normalizeLanguage("zh-Hans-CN") === "zh-Hans-CN");
check("normalizeLanguage zh_CN", normalizeLanguage("zh_CN") === "zh-CN");

const zhVoiceLocales = voiceLocalesFor("zh-Hans-CN");
check("zh-Hans-CN voice locales start with zh_CN", zhVoiceLocales[0] === "zh_CN", zhVoiceLocales.join(","));
check("zh-Hant voice locales start with zh_TW/HK", voiceLocalesFor("zh-Hant")[0].startsWith("zh_"));
check("fr-FR voice locales", voiceLocalesFor("fr-FR")[0] === "fr_FR");

const zhStrings = uiStringsFor("zh-Hans-CN");
check("zh-Hans-CN maps to zh strings", zhStrings.play === "播放");
check("zh-Hant-TW maps to zh-TW strings", uiStringsFor("zh-Hant-TW").replay === "重新播放");
check("unknown falls back to en", uiStringsFor("xx-YY").play === "Play");
check("counter zh", slideCounter(zhStrings, 2, 10) === "第 2 / 10 页", slideCounter(zhStrings, 2, 10));
check("counter en", slideCounter(uiStringsFor("en"), 2, 10) === "Slide 2 / 10");

check("audio extension valid", ["m4a", "wav"].includes(audioExtension()), audioExtension());

// ---- audio ----
const sayOk = await isSayAvailable();
check("say available", sayOk);

if (sayOk) {
  const zhCandidates = await resolveVoiceCandidates("zh-Hans-CN");
  check("zh voice candidates found", zhCandidates.length > 0, zhCandidates.slice(0, 3).map(v => `${v.name}(${v.locale})`).join(", "));
  const enCandidates = await resolveVoiceCandidates("en-US");
  check("en voice candidates found", enCandidates.length > 0, enCandidates.slice(0, 3).map(v => `${v.name}(${v.locale})`).join(", "));

  const dir = mkdtempSync(join(tmpdir(), "roam-ui-fly-test-"));

  // Chinese synthesis (the case that broke with a wrong voice earlier).
  // Skipped, not failed, when the host has no zh voice installed (e.g. CI images).
  const zhClip = zhCandidates.length
    ? await synthesizeClip("你好，欢迎使用 roam-ui-fly。", "zh-Hans-CN", join(dir, "zh.m4a"))
    : null;
  check("zh clip synthesized", zhClip !== null || zhCandidates.length === 0, zhClip ? `${zhClip.voice}, ${zhClip.duration.toFixed(2)}s` : zhCandidates.length ? "null" : "no zh voice installed — skipped");
  check("zh clip duration plausible", zhClip === null || zhClip.duration > 1.0, `${zhClip?.duration.toFixed(2)}s`);
  check("zh audio file exists", zhClip === null || existsSync(join(dir, "zh.m4a")));

  const enClip = enCandidates.length
    ? await synthesizeClip("Hello and welcome to roam-ui-fly.", "en-US", join(dir, "en.m4a"))
    : null;
  check("en clip synthesized", enClip !== null || enCandidates.length === 0, enClip ? `${enClip.voice}, ${enClip.duration.toFixed(2)}s` : enCandidates.length ? "null" : "no en voice installed — skipped");
  check("en clip duration plausible", enClip === null || enClip.duration > 1.0, `${enClip?.duration.toFixed(2)}s`);

  // Japanese voice resolution + synthesis
  const jaCandidates = await resolveVoiceCandidates("ja");
  check("ja voice candidates found", jaCandidates.length > 0, jaCandidates[0] ? `${jaCandidates[0].name}(${jaCandidates[0].locale})` : "none");
  const jaClip = jaCandidates.length
    ? await synthesizeClip("こんにちは。テストです。", "ja", join(dir, "ja.m4a"))
    : null;
  check("ja clip synthesized", jaClip !== null, jaClip ? `${jaClip.voice}, ${jaClip.duration.toFixed(2)}s` : "skipped");

  // ---- procedural music + sound effects ----
  const music = await generateMusic(join(dir, "music.wav"), "ambient", "roam-ui-fly test");
  check("music generated", music.duration > 5, `${music.duration}s`);
  const wav = readFileSync(join(dir, "music.wav"));
  check("music is a WAV", wav.toString("ascii", 0, 4) === "RIFF" && wav.toString("ascii", 8, 12) === "WAVE");
  check("music WAV sized plausibly", wav.length > 100_000, `${wav.length} bytes`);
  // pure-Node WAV header probe (this is how Windows measures clip durations)
  const probed = wavDurationSeconds(wav);
  check("wavDurationSeconds matches", Math.abs(probed - music.duration) < 0.1, `${probed.toFixed(2)}s vs ${music.duration}s`);
  // same title + style → deterministic byte-identical tune
  await generateMusic(join(dir, "music2.wav"), "ambient", "roam-ui-fly test");
  check("music deterministic", readFileSync(join(dir, "music2.wav")).equals(wav));

  const sfx = await generateSfx(dir, "assets/audio");
  for (const name of ["click", "pop", "chime", "whoosh"] as const) {
    const buf = readFileSync(join(dir, `${name}.wav`));
    check(`sfx ${name} is a WAV`, buf.toString("ascii", 0, 4) === "RIFF", `${buf.length} bytes`);
  }
  check("sfx paths relative", sfx.click === "assets/audio/click.wav");

  // ---- templates with real clips ----
  const slides = [
    { title: "第一页", html: "<p>你好世界</p>", audio: "assets/audio/seg-1.m4a", audioDuration: zhClip?.duration ?? 2 },
    { title: "Second", html: "<p>Hello world</p>", audio: "assets/audio/seg-2.m4a", audioDuration: enClip?.duration ?? 2 },
  ];
  const extras = { music: "assets/audio/music.wav" as string | null, sfx };
  const deck = buildSlides(
    { title: "测试 Deck", language: "zh-Hans-CN", width: 1280, height: 800, strings: zhStrings },
    slides,
    extras,
  );
  check("slides html lang=zh", deck.includes('<html lang="zh-Hans-CN">'));
  check("slides counter localized", deck.includes("第 1 / 2 页"));
  check("slides embeds audio path", deck.includes("assets/audio/seg-1.m4a"));
  check("slides escapes </script> in slide html", !deck.includes("</script>\") <\\/script"));
  check("slides music wired", deck.includes('MUSIC_URL = "assets/audio/music.wav"'));
  check("slides sfx wired", deck.includes('"whoosh":"assets/audio/whoosh.wav"'));
  check("slides ducking wired", deck.includes("musicDuck(true)"));

  const film = buildVideo(
    { title: "Video 测试", language: "zh-Hans-CN", width: 1280, height: 800, strings: zhStrings },
    slides,
    extras,
  );
  check("video html has overlay", film.includes('id="overlay"'));
  check("video embeds durations", film.includes("duration") && film.includes(String(zhClip?.duration ?? 2).slice(0, 6)));
  check("video music wired", film.includes("musicStart();"));
  check("video end chime", film.includes('sfx("chime")'));
  const out = join(dir, "video.html");
  (await import("node:fs")).writeFileSync(out, film);
  console.log(`  artifacts in ${dir}`);

  const proto = buildPrototype(
    { title: "P", language: "fr-FR", width: 1280, height: 800, strings: uiStringsFor("fr-FR") },
    "<p>Bonjour</p>",
    { audio: "assets/audio/seg-1.m4a", duration: 2 },
    extras,
  );
  check("prototype narration button fr", proto.includes("Écouter"));
  check("prototype lang fr", proto.includes('<html lang="fr-FR">'));
  check("prototype music toggle fr", proto.includes("Musique") && proto.includes('id="uf-music"'));

  const specPage = specToBodyHtml("Line one.\n\nLine two.", "T", zhStrings);
  const proto2 = buildPrototype(
    { title: "T", language: "zh-CN", width: 1280, height: 800, strings: zhStrings },
    specPage,
    null,
  );
  check("spec fallback page", proto2.includes("Line one.") && proto2.includes("<p>"));

  // full document passthrough keeps/sets lang
  const passthrough = buildPrototype(
    { title: "X", language: "de-DE", width: 1280, height: 800, strings: uiStringsFor("de-DE") },
    "<!DOCTYPE html><html><body>hi</body></html>",
    null,
  );
  check("passthrough adds lang", passthrough.includes('<html lang="de-DE"'));
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
