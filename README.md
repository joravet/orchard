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

**Uninstalling:** use Windows Settings → Apps → Installed apps. Your settings, sign-in, Listen List and backups stay in `%APPDATA%\Orchard`; delete that folder if you want them gone too.

**"Windows protected your PC":** the installer isn't code-signed, so if you download it or copy it from another PC, Windows may warn about an unknown publisher. Choose **More info → Run anyway**, and only do that for an installer you trust.

## Updating

The installed app looks for a new version on this repository's GitHub releases shortly after it starts and every few hours. When there is one, the sidebar shows **Update available**, and **Settings → About → Updates** shows what's new.

- Nothing is downloaded until you press **Download**.
- When it has downloaded, press **Restart and update**. If you quit Orchard instead, it installs as Orchard closes.
- Your settings, sign-in, queue and Listen List stay.
- The check is a plain request to GitHub, with no account, token or ID.

`npm start` runs from the source code and doesn't update itself: get the new code and run `npm install`. An installed copy built before in-app updates were added needs the new installer run once by hand.

**What you're trusting:** the installer isn't code-signed, so Orchard can't check who made an update. It downloads over HTTPS from this repository's releases and checks the file against the checksum published with it, which catches a damaged download but not a bad release. Anyone who can publish a release here can run code on every installed copy.

You can also update by hand: run a newer installer and it upgrades in place.

## Making a release

1. Set the new version: `npm version 0.2.0 --no-git-tag-version` (with your number; it must be higher than the last).
2. Run `npm test`, `npm run typecheck` and `npm run lint`, then commit and push.
3. Run `npm run dist`. It builds and signs, and never publishes anything.
4. On GitHub, open **Releases → Draft a new release**.
5. Under **Choose a tag**, type `v` and the version (`v0.2.0`) and create it.
6. Write the release notes. They're shown in the app under "What's new", as plain text.
7. Attach both of these from the `release` folder, from the same build:
   - `Orchard-Setup-0.2.0.exe`
   - `latest.yml`
8. Leave **Set as a pre-release** off and press **Publish release**. The app doesn't see drafts or pre-releases.

Don't rename the files: `latest.yml` names the installer and holds its checksum. To check, open an older installed copy and press **Check for updates**.

Protect the GitHub account with two-factor sign-in (see "What you're trusting" above).

## Development

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm run start:debug` | Launch with DevTools open |
| `npm run dist` | Build a Windows installer and `latest.yml` (never publishes) |

The code is split into `src/main` (Electron main process), `src/ui` (React app), and `src/dev` (mock library). The logic that can be tested on its own lives in `src/ui/lib`.

I built Orchard with AI coding tools.

## Limitations

- Apple's web player tops out at 256 kbps AAC, so streamed music has no lossless or Dolby Atmos.
- Orchard depends on music.apple.com and could break if Apple changes it.

## License

[MIT](LICENSE) for Orchard's own code. Orchard is not affiliated with or endorsed by Apple. Apple Music is a trademark of Apple Inc.
