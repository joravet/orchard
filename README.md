# Orchard

[![CI](https://github.com/joravet/orchard/actions/workflows/ci.yml/badge.svg)](https://github.com/joravet/orchard/actions/workflows/ci.yml)

An unofficial Apple Music desktop client for Windows, built with Electron, React, and TypeScript. It stays fast with 10,000-song playlists and adds an audio engine, synced lyrics, and local file playback.

![Orchard playing a playlist](docs/images/playlist.jpg)

| Synced lyrics | Equalizer |
|---|---|
| ![Lyrics panel](docs/images/lyrics.jpg) | ![Equalizer settings](docs/images/equalizer.jpg) |

*Screenshots use the built-in mock library, not real artists.*

## Features

- **Large libraries:** virtualized lists, instant search inside playlists, multi-select, and drag-to-reorder with undo
- **Audio engine:** 10-band EQ, loudness normalization, headphone correction, and crossfades
- **Lyrics:** word-by-word and line-by-line sync, with [LRCLIB](https://lrclib.net) as a fallback
- **Local files:** FLAC and WAV play at full quality through the same engine
- **Desktop integration:** tabs, mini player, tray controls, Last.fm scrobbling, and Discord status

The full list is in [docs/FEATURES.md](docs/FEATURES.md).

## How it works

```
┌───────────────── castLabs Electron (Widevine DRM) ─────────────────┐
│  music.apple.com  (hidden)                                         │
│    └─ MusicKit JS instance  ← configured by Apple, owns playback   │
│  #orchard-host  (shadow DOM, injected)                             │
│    └─ React UI  →  api.music(...) / setQueue / play / events       │
└────────────────────────────────────────────────────────────────────┘
```

Orchard loads Apple's web player, hides its interface, and draws its own React UI on top. Apple's page still handles sign-in, tokens, and DRM.

## Engineering decisions

- **Use Apple's page instead of the API.** This needs no paid developer account, and sign-in and DRM keep working as Apple built them. The cost is memory: Apple's hidden app still runs underneath.
- **Load and shuffle playlists in the app.** Apple's API returns 100 songs at a time. Orchard loads every page, drops unavailable songs, and checks the count against Apple's total, so a partial response is never saved as a complete playlist.
- **Recover from playback failures.** Watchdogs skip broken tracks, advance when a song ends without moving on, and resume after the connection drops.
- **Limit requests.** At most eight run at once, and background work always waits behind the page you're viewing.
- **Two players that take turns.** MusicKit plays one song at a time, so Orchard keeps its own queue and alternates two players: one plays while the other gets the next song ready. That allows real crossfades, with DJ-style transitions where only one song has the bass at a time.

## Try the UI without an Apple account

You need Node 22.12 or later.

```
npm install
npm run dev:ui
```

This opens the interface in your browser with a mock library.

## Run the full app (Windows)

You also need Python 3.7 or later and an Apple Music subscription.

```powershell
npm install
python -m pip install --upgrade castlabs-evs
python -m castlabs_evs.account signup   # free, one time
npm run vmp:dev                         # signs Electron so full songs play
npm start
```

Without the signing step, Apple only plays 30-second previews. Run `npm run vmp:dev` again whenever Electron is reinstalled.

## Install it as an app

With the setup above done, build the installer:

```powershell
npm run dist
```

It creates `release\Orchard-Setup-<version>.exe`. Quit Orchard first (from the tray icon too), then run it. It installs for your Windows account only, needs no admin rights, adds desktop and Start menu shortcuts, and opens Orchard.

The installed app uses the same settings and sign-in as `npm start`, so there's nothing to set up again. If you used `npm run shortcut` before, the installer replaces those shortcuts (without the Ctrl+Alt+O hotkey); if you pinned Orchard to the taskbar, unpin it and pin the installed one.

The build signs the app with your castLabs account and stops if it can't. If the login has expired, run `python -m castlabs_evs.account reauth`, then `npm run dist` again.

**Updating:** get the new code, run `npm install` and `npm run dist`, quit Orchard, and run the new installer. It upgrades in place.

**Uninstalling:** use Windows Settings → Apps → Installed apps. Your settings, sign-in, Listen List and backups stay in `%APPDATA%\Orchard`; delete that folder if you want them gone too.

**"Windows protected your PC":** the installer isn't code-signed, so if you download it or copy it from another PC, Windows may warn about an unknown publisher. Choose **More info → Run anyway**, and only do that for an installer you trust.

## Development

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm run start:debug` | Launch with DevTools open |
| `npm run dist` | Build a Windows installer (see above) |

The code is split into `src/main` (Electron main process), `src/ui` (React app), and `src/dev` (mock library). The logic that can be tested on its own lives in `src/ui/lib`.

I built Orchard with AI coding tools.

## Limitations

- Apple's web player tops out at 256 kbps AAC, so streamed music has no lossless or Dolby Atmos.
- Orchard depends on music.apple.com and could break if Apple changes it.

## License

[MIT](LICENSE) for Orchard's own code. Orchard is not affiliated with or endorsed by Apple. Apple Music is a trademark of Apple Inc.
