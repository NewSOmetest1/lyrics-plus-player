# Lyrics+

**English** · [Русский](README.ru.md)

A local-first desktop music player for Linux and Windows with karaoke-grade lyrics,
listening stats, Discord Rich Presence, a Spotify release feed, Track Radio autoplay
and an external lossless downloader. Built with **Electron 45 (Chromium)**, **React 18**,
**TypeScript**, **Tailwind**, **framer-motion** and **Zustand**.

![Lyrics+](assets/icon.png)

Chromium decodes FLAC, ALAC, WAV, MP3, Opus, OGG and AAC natively and routes
them through PipeWire/PulseAudio. No WebKitGTK compositor spin, no libmpv.

## Screenshots

| Library | Karaoke lyrics |
| --- | --- |
| ![Library view](docs/screenshots/01-library.png) | ![Karaoke lyrics](docs/screenshots/03-karaoke.png) |
| **Artists** | **Options & Providers** |
| ![Artists view](docs/screenshots/02-artists.png) | ![Options and providers](docs/screenshots/04-settings.png) |

Screenshots use the built-in demo library from the browser preview.

## Features

- **Linux + Windows builds** — AppImage for Linux and portable/NSIS builds for Windows.
- **Hardware-accelerated playback** — Chromium media pipeline, FLAC / Hi-Res
  FLAC / ALAC / WAV / MP3 / OPUS / OGG / M4A / AAC.
- **Track Radio / Autoplay** — start a track and keep the queue going with similar tracks,
  or use **Start Track Radio** from track context menus.
- **Karaoke lyrics** — line-by-line and word-by-word sweep, click any line to
  seek, smooth centered scrolling, fade-out blur, and per-track timing offsets.
- **Multi-folder local library** — `music-metadata` reads tags, embedded covers
  and lyrics. Add, remove and rescan source folders; album, artist, playlist,
  queue and recently-added views share one indexed library.
- **Spotify New Releases** — follows artists from the local Spotify desktop
  client (or the signed-in web profile), shows the last 28 days of releases,
  plays 30-second previews and marks unread releases with sidebar/card badges.
- **External lossless downloader** — queue missing tracks, watch live progress,
  cancel tasks and get an automatic library rescan when a batch finishes. The
  engine is an external Python script, so you can plug in a custom downloader
  for the sources you use.
- **Listening stats** — all-time totals (including files no longer in the
  library), top artists and tracks, a 53-week listening heatmap with daily
  details, "On This Day" memories from previous years and a one-click
  "All-Time Top" playlist.
- **Discord Rich Presence** — shows the current track, artist, album, playback
  state and cover art in Discord. Embedded covers are uploaded to a public image
  host because Discord cannot read local files; no bot token or client secret is
  required.
- **Lucid UI** — frosted-glass surfaces, cover-colored ambient glow, optional
  noise overlay, frameless window with custom controls and crossfade. Dark and
  light palettes are both tuned for readable lyrics, sliders and format badges.
- **Full settings panel** — lyrics timing, font size, width, alignment,
  transparency, compact lyric window, palette colors, ambient/noise toggles,
  provider order, music folders and downloader paths.
- **Provider pipeline** — enable, reorder and prioritize lyric sources:
  LRCLIB, Spotify (sp_dc cookie), Musixmatch (autonomous token), embedded tags
  and Genius (public web search, plain text fallback). Local `.lrc` sidecars
  always win.
- **Quick links menus** — copy/open Spotify and Genius links from track, album and artist pages.
- **Paste Spotify links** — paste a track, album, artist, or playlist URL/URI into Search to resolve and open it directly (supports short share links).
- **Lyrics search** — search every cached lyric line across the library, get a
  highlighted snippet, and jump to the matching timestamp or plain-text line.
- **Browser preview** — the UI runs in a normal browser with a demo library and
  simulated playback.

## Requirements

- Linux (PipeWire/PulseAudio/ALSA, Wayland or X11) or Windows 10/11
- Node.js 18+ and npm
- No Rust toolchain required
- Optional for full streaming/radio fallback resolution: `yt-dlp` in PATH (or `YT_DLP_PATH`)
- Optional for downloads: Python 3 and an external downloader script
  with its own dependencies
- Optional for releases and Spotify lyrics: a Spotify account, signed in
  through Settings → Providers

## Run

```bash
npm install
npm run dev
```

`npm run dev` starts Vite and launches Electron automatically.

### Browser preview

Open `http://localhost:1420` while Vite runs. The title bar shows a **Preview**
badge and the app uses a demo library. No audio is produced in the browser.

### Production build

```bash
npm run build        # typecheck + Vite + electron-builder (current platform default)
npm run build:app    # typecheck + Vite only
npm run build:linux  # AppImage (x64)
npm run build:win    # Windows portable + NSIS (x64)
npm run dist         # package the current dist/ with electron-builder
```

Bundles are written under `release/` (AppImage / Windows portable `.exe` / NSIS setup `.exe`).

### Releases

Published builds are available on the
[GitHub Releases](https://github.com/NewSOmetest1/lyrics-plus-player/releases/latest)
page.

## Using the app

1. Click **Add music folder** (or **Add folder** in the library header) and pick
   a directory. The scanner walks it recursively. Repeat to add more sources.
2. Click a track to start playback and open the karaoke view.
3. Drop a `.lrc` file next to an audio file to use local synced lyrics. Enhanced
   LRC word tags (`<mm:ss.xx>`) are supported.
4. Open **New Releases** to browse recent releases from followed artists.
   Connect Spotify in **Settings → Providers** first, then use **Sync** to
   refresh the feed. Tracks that are missing locally can be sent to the
   download queue.
5. Configure the downloader in **Settings → Downloader**: Python/venv path,
   script location and destination music directory. You can point it at your
   own custom script to download from other sources.
6. Open **Stats** to see all-time totals, the listening heatmap and **On This
   Day** memories. Click a track in a memory card to play it.
7. Open **Settings** (gear icon in the sidebar footer) to tune lyrics, folders,
   providers and downloads.

### Listening stats

**Stats** in the sidebar shows all-time listening time and play counts, top
artists and tracks, a year-long activity heatmap and **On This Day** cards for
the closest listening day within three days of today's date in each of the
previous three years. Hover a heatmap cell for the exact time and plays; click a
track in a memory card to play it. Totals include listening recorded for files
that have since been moved or removed from the library.

### Music folders

Removing a folder detaches it from Lyrics+ and removes its tracks from the
library database. Audio files on disk are never deleted.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `←` / `→` | Seek −5 s / +5 s (`Shift` = 15 s) |
| `↑` / `↓` | Volume ±5% |
| `N` / `P` | Next / previous track |
| `M` | Mute |
| `F` | Immersive lyrics (hide side panels) |
| `Q` | Toggle queue |
| `L` | Toggle Library / Now Playing |
| `/` | Jump to library search |
| `Ctrl+F` | Search within lyrics (player view) |
| `Esc` | Close queue / settings or exit immersive mode |

Shortcuts are layout-independent: on Russian or other non-Latin layouts the
same physical keys work (`F` stays on the `F` key). Letter shortcuts follow the
active Latin layout when one is selected, so Dvorak and AZERTY mnemonics keep
working.

## Settings

Settings are stored in `settings.json` in Electron's user-data directory
(`~/.config/lyrics-plus-player/settings.json` on Linux) and applied instantly.
`library.json` holds the library index and keeps a fallback copy of the same
values. Listening history lives in `stats.json` next to them.

### Lyrics & Display

- **Global delay** — −2000…+2000 ms timing offset for karaoke.
- **Per-track offset** — saved individually for the current track.
- **Karaoke font size** — 32–64 px.
- **Lyrics width** — 480–1600 px.
- **Alignment** — left, center or right.
- **Transparency** — overall lyrics opacity.
- **Compact synced mode** — lines before/after the active line plus optional
  fade-out blur.
- **Visuals** — colorful ambient background, noise overlay, ambient intensity
  and custom active/inactive/accent colors.

### Appearance

Open **Lucid appearance** from Settings to switch between the dark and light
palettes, pick fonts, radius, borders, glass blur and ambient intensity. Dark is
the default. Both palettes retune the player bar, seek and volume sliders,
transport icons, time labels and format badges so they stay readable against
their surfaces.

### Providers

Providers are queried top to bottom. Use the arrows to reorder and the checkbox
to enable/disable. The first provider with synced lyrics wins; a plain-text
result is used only when no provider returns timestamps.

1. **LRCLIB** — free, no key required.
2. **Spotify** — requires the `sp_dc` cookie of a logged-in account. The app
   resolves the track through the Spotify search API and reads Color Lyrics.
3. **Musixmatch** — anonymous app-mobile token, refreshed automatically.
4. **Embedded tags** — FLAC Vorbis `LYRICS`, ID3 `USLT`/`SYLT`.
5. **Genius** — public web search, no token. Plain text only, so it runs after
   the timed sources and translation pages are rejected.

Local `.lrc` sidecars are checked before any provider. A failed online lookup
never blocks playback.

### Discord Rich Presence

Set **Discord application id** under **Settings → Providers → Discord Rich
Presence** to the Application ID of an app you created at
discord.com/developers/applications. Leave it empty to disable the integration.
Only the public Application ID is needed — never use a bot token or client
secret. The Discord desktop client must be running.

Embedded artwork is resized, uploaded to a public image host (`uguu.se`, with
`pomf2.lain.la` as a fallback) and validated before it is sent to Discord.
Temporary URLs are refreshed before they expire. If a track has no embedded
cover, or the upload fails, the app falls back to iTunes song and album artwork.

### Music Folders

Add or remove library roots, see how many tracks each folder owns, and rescan
all sources in one click. Removing a source never deletes files from disk.

### Downloader

- **Python / venv path** — interpreter used to run the downloader script.
- **Downloader script path** — a custom Python script. The default is
  empty, so set this before queueing downloads.
- **Music directory** — where finished files are written.

**Custom scripts.** Lyrics+ does not hard-code a download service. You can add
any Python script as long as it accepts a text file of links as its first
argument, writes finished files into the configured music directory and prints
progress to stdout.

Download progress is parsed from the script output. Completion triggers a
library rescan and refreshes New Releases download badges.

## Architecture

```
electron/
  main.ts        window, IPC, dialogs, media:// protocol, resize handles
  preload.ts     sandboxed contextBridge API (CommonJS)
  scanner.ts     music-metadata scanner, stable 52-bit ids, cover cache
  lyrics.ts      sidecar → provider pipeline → JSON cache
  media.ts       media:// audio + cover protocol with Range support
  store.ts       library/settings/lyrics JSON persistence
  stats.ts       daily listening buckets, all-time totals, stats.json
  discord.ts     Discord Rich Presence and cover upload/validation cache
  downloader.ts  external downloader process, queue, progress parsing
  releases.ts    Spotify release feed, previews, download status
  spotify-auth.cjs   Spotify cookie capture and storage
  spotify-desktop.ts local Spotify collection reader (followed artists)
  spotify-web.ts     web-player GraphQL client (discography, albums)
  track-names.ts     artist/title normalisation helpers
src/
  App.tsx        app shell, view transitions, shortcuts
  components/
    artists/     artist grid and detail view
    background/  cover-colored ambient background, noise overlay
    layout/      custom titlebar, sidebar
    library/     library grid, track rows
    lyrics/      tabs, line animations, centered scroller
    player/      now playing view/panel, player bar, queue
    releases/    New Releases feed and download drawer
    settings/    Options & Providers modal
    stats/       listening statistics, activity heatmap, memories
    ui/          cover art, buttons, toaster, equalizer
  data/          demo library for browser preview
  hooks/         smooth 60 fps position, cover palette, MPRIS/Discord bridge
  lib/           Electron bridge, AudioEngine, LRC parser, colors, stats helpers
  store/         Zustand player, settings, releases, downloads and toast stores
docs/
  screenshots/   README screenshots
```

### Playback contract

The renderer owns playback through a single `HTMLAudioElement`. It emits a
snapshot every 33 ms with
`{ path, positionMs, durationMs, paused, volume, eof, bitPerfect }`;
`ended` fires once per track. The main process only handles files, dialogs,
scanning, lyrics, stats, releases, downloads, Discord RPC and the `media://`
protocol.

Track IDs are stable 52-bit FNV-1a hashes of the file path. Cover art is written
to `$XDG_CONFIG_HOME/lyrics-plus-player/covers` and served through `media://`.

## Notes

- **Frameless window** — drag from the title bar, resize from any edge.
- **Wayland** — Chromium starts with `UseOzonePlatform` and
  `--ozone-platform=wayland` when `WAYLAND_DISPLAY` is set.
- **Sandbox** — `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true`; the preload is bundled as CommonJS.
- **Themes** — `src/index.css` holds the dark palette and the
  `html[data-lucid-light="true"]` overrides used by **Lucid appearance**.
- **Listening history** — stored in `stats.json` next to `library.json`. Daily
  buckets power the heatmap and memories; legacy all-time stats are folded into
  the day of their last play the first time the updated app reads them.
- **Legacy Tauri backend** — archived under `legacy-tauri/` for reference only.

## Troubleshooting

- **Blank window** — run `npm run dev` and check the terminal; the renderer log
  is forwarded in development.
- **Covers missing in the library** — only embedded artwork is extracted for
  local views. Embed art in the file or extend `electron/scanner.ts`.
- **No cover in Discord** — check the Application ID under Settings → Providers
  and keep the Discord desktop client running. The app uploads embedded art to a
  public image host and falls back to iTunes artwork; a track with no embedded
  cover and no catalog match will show no image.
- **No online lyrics** — check network access to `lrclib.net`; requests carry a
  descriptive `User-Agent`. Enable the providers you want in Settings.
- **Spotify provider empty** — `sp_dc` cookies expire; paste a fresh value.
- **New Releases empty** — sign in under Settings → Providers, then press
  **Sync**. The feed shows releases from the last 28 days; artists with no
  recent releases stay empty.
- **Downloads do not start** — set the Python and script paths in Settings →
  Downloader. The script must exist and its Python dependencies must be
  installed for the selected interpreter.
