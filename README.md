# roam-ui-fly

Roam/Pi package that registers a single **`ui-fly`** tool for the Roam (Electron) agent.

The tool builds self-contained HTML artifacts — interactive prototypes, slide decks, and
narrated HTML videos — with narration audio generated locally (macOS `say`,
Windows SAPI via PowerShell `System.Speech`)
text-to-speech engine. No CLI, no server, no external API keys.

## Install

```bash
pi install ./roam-ui-fly           # local package (directory name)
# or, once published:
pi install npm:@roam-agent/roam-ui-fly
```

## The `ui-fly` tool

| Parameter | Type | Description |
|---|---|---|
| `kind` | `"prototype" \| "slides" \| "video"` (required) | What to build. `video` = auto-advancing narrated slide film. |
| `title` | string (required) | Artifact title; also the folder name. |
| `language` | string (optional) | BCP-47 language tag (e.g. `zh-Hans-CN`, `ja`, `fr-FR`). All generated UI chrome and the TTS voice follow this language. **Defaults to the system language.** |
| `html` | string (optional) | Complete HTML document (or `<body>` fragment). Used as-is for `prototype`; required for `slides`/`video` unless `slides` is given. |
| `slides` | array (optional) | `[{ title?, html, narration? }]` — slides with per-slide narration. |
| `narration` | string \| string[] (optional) | Narration text. `prototype`: one string. `video`: segment array (or per-slide `narration`). |
| `audio` | boolean (optional) | Generate TTS audio (default: on when narration is present; always on for `video`). |
| `music` | boolean (optional) | Generate a procedural background-music loop (default `false`). Starts on first user gesture, ducks under narration. |
| `music_style` | `"ambient" \| "calm" \| "upbeat" \| "dramatic"` (optional) | Music style; also implies `music` (default `ambient`). |
| `sound_effects` | boolean (optional) | Generate UI sound effects — click / pop / chime / whoosh — wired into buttons and slide transitions (default `false`). |
| `width` / `height` | number (optional) | Stage size (default 1280×800). |
| `open` | boolean (optional) | Additionally open the artifact in the default browser (default `false`). |
| `mp4` | boolean (optional) | Video kind only: export `video.mp4` (H.264/AAC, ffmpeg required; default `true`, pass `false` to skip). |
| `pdf` | boolean (optional) | Slides kind only: also export `slides.pdf`, one page per slide (ui-fly required). |
| `pptx` | boolean (optional) | Slides kind only: also export `slides.pptx`, one full-bleed picture per slide (ui-fly required). |
| `snapshots` | boolean (optional) | Also save per-slide PNG captures to `snapshots/` — `slide-01.png`, … (all kinds; prototype kind captures a single `snapshot.png`). |

Prototypes and slide decks are automatically previewed in a **ui-fly Electron
window** (`ui-fly serve`), sized to the stage; `open` only adds a browser tab on
top of that. Videos are **not** previewed — their deliverable is the `video.mp4`
file on disk. If the `ui-fly` CLI is not installed, non-video builds still
succeed with a warning.

Document/video exports capture each slide headlessly with ui-fly and assemble
the file in pure Node (ffmpeg only for the MP4 mux — macOS `say` clips are
transcoded to WAV first; the PDF and PPTX writers are dependency-free).
| `output_dir` | string (optional) | Base directory, relative to the session cwd (default `prototypes`). |

### Behavior

- Artifacts land in `<cwd>/<output_dir>/<slug>/` with `index.html` plus `assets/audio/*.m4a` (and `*.wav` when music/SFX are enabled).
- Every generated HTML file is fully self-contained (inline CSS/JS, relative audio paths)
  and its `<html lang>` matches the resolved language.
- The voice list comes from the OS TTS engine (`say -v '?'` on macOS, SAPI on
  Windows), with per-language quality preferences, neural-variant upgrades
  (`Name (Premium)` / `Name (Enhanced)`), a novelty-voice blocklist, and a
  retry loop: suspiciously short outputs try the next candidate voice.
- Without a TTS engine, audio is skipped with a warning and the HTML still builds.
- Music and sound effects are synthesized in-tool (pure Node, no dependencies) as WAV:
  seeded chord-pad/arp loops per style, plus four one-shot UI sounds.
- `slides`: arrow-key / click navigation, progress bar, localized counter, per-slide speaker button.
- `video`: click-to-play film that advances each slide when its narration ends; replay button; progress bar.

### Language

Pass `language` explicitly (e.g. `zh-Hans-CN`) or omit it to use the OS language
(read from `AppleLanguages`, falling back to `Intl`). Text content the model writes
and the generated narration audio both follow that language.

## Development

```bash
npm install
npm run typecheck
```

Extension code in `src/` is loaded directly by Pi via jiti (TypeScript, no build step).
