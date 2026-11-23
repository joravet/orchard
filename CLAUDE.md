# Orchard: project notes for Claude

This is the handoff file for Orchard. It carries over everything learned while
building the app in a long chat. Read it before changing anything. The README
covers features from the user's side; this file covers how the app works
inside, why it was built that way, what's fragile, and what's left.

## The user and how they work

- Jackson, a software engineer who is new to Claude Code. He's on **Windows**,
  and the project lives at `C:\Users\jacks\Projects\orchard`.
- He uses Orchard every day as his Apple Music client. His library is large: a
  **Liked playlist of ~11,350 songs** and queues of 10,000+ songs. Anything
  O(n²) on playlists or the queue shows up immediately.
- He judges the app against **Cider** (another Apple Music client) and often
  sends screenshots or videos of Cider for how something should look or feel.
- He reports bugs in numbered lists. Fix every item, then report back per
  item, saying plainly what was verified and what wasn't.
- How he runs it: `npm run build` then `npm start`. Run `npm install` only when
  a dependency changes. A full restart (quit from the tray too) is needed when
  `src/main/*` changes.
- In the chat he received full-project zips extracted with `Expand-Archive`.
  **That file-shuffling was a cause of problems**: extracting over the old
  folder never deletes files, so a stale `src/ui/state/local.ts` once shadowed
  the renamed `local.tsx` and broke the build. If you rename or delete a file,
  tell him to delete the old copy (or do it yourself).
- He has asked not to have the musicUserToken or `media-user-token` pasted
  anywhere public. Logs he sends may contain it; don't repeat it back.

## What Orchard is

A free Apple Music desktop client for Windows, meant to be "like Cider but
better". It loads **music.apple.com** inside **castLabs Electron** (an
Electron fork with Widevine DRM), hides Apple's UI, and injects its own React
UI into a shadow root. That UI drives the page's own **MusicKit JS v3**
instance. Apple handles sign-in, tokens and DRM exactly as in Chrome, so
Orchard needs no developer token.

## Tech stack

- **Shell:** castLabs Electron `v44.5.1+wvcus` (Widevine). It must be
  VMP-signed for full-length streams: `npm run vmp:dev`, using a free castLabs
  EVS account via Python `castlabs-evs`.
- **UI:**
  - React 19 + TypeScript, bundled by Vite into one IIFE, `dist/ui/orchard-ui.js`.
  - The main process injects it into the page at `dom-ready`.
  - Mounted in a shadow root (`#orchard-host`) so Apple's CSS can't leak in.
- **Main process:** TypeScript, bundled by esbuild (`scripts/build-main.mjs`)
  into `dist/main/`.
- **Styling:**
  - `src/ui/styles.css` is the base. `src/ui/theme.css` is the redesign and
    all later tweaks, concatenated after it, so it wins.
  - Inter variable font, inlined woff2, registered on `document.head` as
    "Inter Orchard".
  - Icons are lucide-react, wrapped in `components/icons.tsx`.
- **Dependencies:** `music-metadata` (local file tags and covers),
  `lucide-react`, `@fontsource-variable/inter`.
- **Tests:** `node --test --experimental-strip-types test/*.test.ts`. There
  are 70 tests, all passing. They cover pure logic in `src/ui/lib/*` only
  (`lib/playqueue.ts` holds the testable parts of the playback core).
- **Lint:** `npm run lint` (ESLint, React hooks rules only; tsc covers the rest).
  Imports inside `lib/` used by tests need explicit `.ts` extensions.

## Commands

| Command | Use |
|---|---|
| `npm run build` | UI (vite) + main (esbuild) |
| `npm start` | build + launch |
| `npm run start:debug` | launch with DevTools (the only build with an inline source map) |
| `npm run lint` | ESLint (hooks rules) |
| `npm run dev:ui` | UI in a normal browser against a **mock MusicKit** with hot reload (best for UI work) |
| `npm run typecheck` | `tsc --noEmit` (covers main + ui) |
| `npm test` | unit tests |
| `npm run vmp:dev` | VMP-sign the dev Electron (re-run after reinstalling electron) |
| `npm run shortcut` | Desktop/Start-menu shortcut, Ctrl+Alt+O, AUMID-stamped |
| `npm run dist` | Windows installer to `release/` |

Before handing anything back, run `npm run typecheck`, `npm run lint`,
`npm test` and `npm run build`.

## File map

```
src/main/
  main.ts         Window, Widevine wait, Chrome UA, CSP strip, UI injection,
                  titleBarOverlay (height 48), mini player, window-state memory,
                  crash/event log, beforeunload override, flushStorageData,
                  webRequest hooks, disable-quic, AutoEQ fetch allow-list
  preload.ts      window.orchardNative bridge (local, prefs, lastfm, fetchText,
                  pathForFile...). Also runs METRICS_STUB in the main world.
  metricsStub.ts  Page script that answers xp.apple.com analytics locally
  local.ts        orchard-local:// protocol, folder scan, covers, .lrc, import
                  to Apple's auto-add folder
  extras.ts       Tray, desktop prefs (desktop-prefs.json), login item, Discord IPC
  lastfm.ts       Last.fm signing/auth; the secret stays in the main process
src/ui/
  index.tsx, App.tsx, shell.ts, native.ts
  musickit/   bridge.ts (mk(), api(), paging), library.ts, catalog.ts,
              edit.ts (playlist edits, create, delete), lyrics.ts,
              popularity.ts (album "popular" dots), types.ts
  state/      player.ts  (the playback core, see below)
              audio.ts   (Web Audio engine)
              output.ts  (output device + media-element src hook)
              collections.ts, membership.ts (playlist membership/edits),
              local.tsx (local library; renamed from .ts), releases.ts (New tab),
              discover.ts, listenlist.ts, lastfm.ts, ui.ts, router.ts,
              store.ts (createStore + loadSetting/saveSetting, key prefix
              "orchard."), pins.ts, desktop.ts, ambient.ts, home.ts (Home
              shelves cache + the user-chosen shuffle playlist)
  lib/        Pure logic: queue, ids (filter/membership), sort, paging, clock
              (smooth lyric clock), loudness (BS.1770, EQ presets, AutoEQ
              parse, ESTIMATED_PROFILES), listparse (CSV + buildReel),
              discover, artists, palette, scrobble, lyrics-parse, cache
              (IndexedDB "orchard-cache" + slimTrack), marquee, hooks
  components/ PlayerBar (Transport, SeekRow, Slider, NowCard...), TrackList
              (virtualized, ROW px), QueuePanel, Lyrics, TopBar, Sidebar,
              Artwork, Modal, ContextMenu, PlaylistPicker, PanelResizer,
              SettingsOverlay, NowPlayingViews (full screen + mini), trackMenu,
              playlistActions (delete), DropZone, Marquee, MediaCard, icons
  views/      Home, New, Listen (Listen List + slot machine), Collection
              (playlist/album), Artist, Library, Search, Local, Settings
src/dev/      mock-musickit.ts + main.ts: browser harness for npm run dev:ui
scripts/      build-main.mjs, vmp-sign.cjs, create-shortcut.ps1
test/         node:test unit tests
```

## Architecture and key decisions (with the why)

### Running Apple's page instead of using the API directly
- The goal was no developer token, DRM that just works, and Apple's own
  sign-in. The cost: Apple's hidden web app runs underneath and uses memory.
- Switching to WebView2 or Cider-4-style custom engines was researched and
  rejected. Cider 4 dropped MusicKit for its own engine to get Atmos, which
  means a big rebuild and reliance on undocumented endpoints.
- **Lossless and Atmos aren't offered to web players.** Quality is 256 kbps
  AAC (or a 64 kbps data saver). Don't promise more.

### Playback core (`state/player.ts`)
`playerStore` holds `mode` ("apple" | "local"), `queue`, `position`,
`nowPlaying`, `isPlaying` and the shuffle/repeat flags. `timeStore` holds
`time` and `duration`.

- **loadQueue(list, startWith)**
  - Tries `setQueue` strategies (`items`, then `songs`) and remembers the one
    that worked in `queueStrategy.v2`.
  - Loads with `startPlaying: false`, then starts the right song exactly once.
  - **Apple silently drops unplayable songs**, so queue indexes shift. Never
    trust `startWith` or `queue.position` alone: find the wanted song with
    `matchesItem()` (it matches id, playParams.id or catalogId). This was the
    "every click plays the first song" bug.
  - The AbortError "play() was interrupted by a new load" is not a failure.
    Don't fall back to another strategy over it.
- **toggleShuffle**
  - Only replaces Up Next; the current song keeps playing.
  - Shuffle on: the rest of the list, shuffled. Shuffle off: the songs after
    the current one, in order. Play Next/Later extras stay at the front.
  - Implemented as an in-place removal of upcoming items
    (`removeQueueIndices(..., { rebuild: false, keepContext: true })`) plus
    `playLater`.
- **removeQueueIndices**
  - Uses Sets (clearing 10k items used to be O(n²)).
  - `queueBatch` suppresses `syncQueue` until the end.
  - Edits MusicKit's internal `_queueItems` in bulk, then falls back to
    `queue.remove(i)`, then to a full rebuild.
- **syncQueue** caches entries per MusicKit item (WeakMap) so unchanged queue
  rows don't re-render. Queue rows borrow artwork from the source list through
  `contextArtwork()`.
- **Play-button flicker fix ("hold")**
  - `holdPlaying()` keeps `isPlaying` true across song changes.
  - The hold ends only after the new song has played steadily for 700 ms
    (`playingReached` + `settleTimer`), so double skips don't flash.
  - `transitionHooks.beforeSkip` in audio.ts lets early advances (crossfade,
    trim silence) hold too.
  - Explicit pauses call `endHold()`.
- **Seeking**
  - `seek()` coalesces: only the latest target runs, and each MusicKit
    `seekToTime` has a 3.5 s timeout plus one retry. Stacked seeks used to
    freeze playback (rapid lyric clicks).
  - While a restored song hasn't started, seeking only moves `pendingSeek`.
- **Network recovery**
  - Network-type playback errors (NETWORK_ERROR, loadSegmentError,
    `Failed to fetch`, offline) pause and show "Reconnecting…" instead of
    skipping through the queue.
  - Orchard pings `aod-ssl.itunes.apple.com` (no-cors) with backoff and on
    the `online` event, then resumes the same song and position.
  - If the same song fails again right after two resumes, it's treated as a
    broken song and skipped.
  - Other errors skip, and playback stops after 5 errors in a row.
- **Session restore**
  - The queue (up to 12,000 items around the current one, slimmed) goes to
    **IndexedDB** under `session.queue.v2`.
  - The tiny position record (`session.pos.v2`: song id, index, time, playing)
    goes to localStorage every 5 s and on `pagehide`/`beforeunload`. The main
    process calls `flushStorageData()` on close and before-quit.
  - The old localStorage session (`session.v1`) is migrated and removed. It
    could silently exceed the ~5 MB quota that the music.apple.com origin
    shares with Apple's own data, which is why "the queue didn't save".
  - On restore:
    - The saved song is shown in the bar right away (`resourceNowPlaying`)
      with its time.
    - `restoredStart` makes the first Play start exactly that queue item, and
      `pendingSeek` moves it to the saved spot.
    - MusicKit often has no `nowPlayingItem` until play is pressed.
  - `sessionReady` prevents overwriting the save before the restore has run.
- **Crash recovery:** after a renderer crash, main reloads the page and sets
  `window.__orchardRecovered`, and the restore then resumes playback.
- **Local mode**
  - A separate `HTMLAudioElement` plays `orchard-local://file/<enc path>`.
    MusicKit events are ignored while in local mode.
  - If the audio engine gets pure digital zeros for ~2.5 s of a playing local
    file, local files switch to "direct" playback (not routed through Web
    Audio), remembered as `local.directAudio`.
- **Media session** handlers and tray commands go through the same functions.

### Audio engine (`state/audio.ts`, "Orchard Audio")
- **Graph:** element → input → norm → fade → correction (AutoEQ, ≤10
  biquads) → preamp → 10-band EQ → M/S width → crossfeed → limiter → volume.
  K-weighted meters tap the input.
- **Loudness normalization:** BS.1770 gating (`lib/loudness.ts`), with the
  measured loudness cached per song. Fades are fade-out then fade-in;
  MusicKit can't play two songs at once, so there are no true overlapping
  crossfades.
- **Silence safety:** the engine used to turn itself off after 6 s of
  silence, which quiet intros and uploaded songs triggered. Now:
  - Once any real sound is heard, `audio.verified` is set and the check never
    runs again.
  - Before that, it takes 12 s of zeros in two different songs.
  - If the engine is off (`audioStore.reason`), a small **"EQ OFF"** tag sits
    in the top-right corner of the song card; clicking it calls
    `retryEngine()`, which reloads.
- **Debugging:** `__orchardPeak()` in DevTools returns the current input peak
  (0 means silence). `__orchardAudio.get()` returns the engine state.
- **Headphone correction:** AutoEQ INDEX.md fetched through the main process
  (allow-listed to `raw.githubusercontent.com/jaakkopasanen/AutoEq/`), or a
  pasted ParametricEQ.txt. "Fractal Design Scape (estimated)" is a built-in,
  clearly labelled estimate from reviews, because AutoEQ has no measurement
  for it.

### CORS, uploads, and the main-process webRequest hooks
- Electron keeps **only one listener per webRequest event**. Everything goes
  through a single `onHeadersReceived` with `urls: ["https://*/*"]`:
  - For music.apple.com mainFrame responses it strips CSP.
  - For `resourceType === "media"` it sets
    `Access-Control-Allow-Origin: https://music.apple.com` and
    `Allow-Credentials: true`.
- `output.ts` hooks `HTMLMediaElement.prototype.src`: any `https:` source gets
  `crossOrigin = "use-credentials"` and logs
  `[orchard] direct audio URL (uploaded song?)`.
- The theory being tested: songs the user imported or uploaded to Apple Music
  play from a plain URL on another Apple host with no CORS header, and Web
  Audio then outputs **silence**. These are the "local tracks in playlists are
  silent" songs. **Not yet confirmed on his machine.**
- `onErrorOccurred` logs failed Apple requests as
  `[orchard:net] network error: <host> <code>` (rate-limited), and important
  hosts also go to the events log.
- **Analytics:** `xp.apple.com` analytics are answered locally by
  `METRICS_STUB`, which fakes XHR, fetch and sendBeacon responses. Cancelling
  them outright made Apple retry in a tight loop: hundreds of "XHR error"
  lines and slow starts. Play reporting (`universal-activity-service`) is
  untouched.
- **QUIC:** `disable-quic` is set because of timeouts on his network. This is
  a guess, not proven; the line is easy to remove if he wants QUIC back.

### Window and shell (`main.ts`)
- **Window controls:** `titleBarOverlay` height 48. The top bar floats over
  the page, and the main panel is CSS-masked with a rounded **notch around
  the window controls** (Cider style). The notch disappears when the lyrics
  or queue panel is open.
- **Closing:** music.apple.com registers `beforeunload`, which silently
  cancels closing in Electron (the "X does nothing" bug).
  `will-prevent-unload` → `preventDefault()`, plus a 2.5 s force-destroy
  fallback.
- **Window state:** position, size and maximized state are saved to
  `userData/window-state.json`. A saved position is ignored if that monitor
  is gone, and nothing is saved while in mini mode.
- **Taskbar:** a single-instance lock. AUMID `dev.orchard.music` with
  `setAppDetails` keeps pinned taskbar icons from duplicating.
- **Diagnostics:** `userData/orchard-events.log` records crashes, reloads,
  unresponsive periods and network errors. `crashReporter` keeps dumps local
  in `Crashpad`. `userData` is `%APPDATA%\Orchard`.

### UI conventions
- **Seek slider:**
  - The fill is painted directly on pointermove, with no React round-trip.
  - A "landing" state shows the drop point until playback catches up.
  - No knob. On hover the bar thickens to 10 px with a cursor line inside it.
- **Lyrics (`components/Lyrics.tsx`):**
  - Per-line **springs** move each line (ω=9.5, ζ=0.86), with a ripple delay
    down the list.
  - Use the CSS `translate` property, **not `transform`**. The active line
    uses `scale`, and `scale` would multiply a `transform` offset, so lines
    drifted and overlapped as the song went on.
  - The list is clamped so there's no blank gap at the start of a song.
  - Clicking a line shows it immediately (`jumpRef`) until the clock reaches
    it.
- **Artwork (`components/Artwork.tsx`):**
  - Failure is tracked per URL, with one retry, then a `fallbackSrc` (a local
    file cover), then a letter tile. Local files with no cover get an empty
    square instead of a tile.
  - The `steady` prop keeps the previous picture until the next one loads
    (player bar, full screen, mini).
  - The browser's broken-image icon is never shown.
- **Local covers for imported songs:** `useLocalArtFor(title, artist)` in
  `state/local.tsx` finds a local file with the same title and artist. The
  local library loads in the background 3 s after launch.
- **Settings** open as a window-like overlay (`SettingsOverlay`, z-index 48:
  above the app, below menus at 50 and dialogs at 60).
- **Right panel:** the lyrics/queue panel can be resized by dragging its left
  edge (`--panel-w`, 260–640, saved as `panelWidth`). Double-click resets it.
- **Toasts** render inside `.main`, so they center over the page.
- **Popular dots:** `musickit/popularity.ts` requests the album with
  `meta[albums:tracks]=popularity`. A track scoring ≥ 0.7 gets a dot. That
  threshold is a guess; Apple's exact rule isn't known. If there are no
  scores, it falls back to the artist's top songs.
- **New tab** (`state/releases.ts`):
  - Weekly check, on Fridays by default, of artists with ≥ N songs in the
    chosen playlist.
  - Artists are matched by their Apple id from the user's own songs, not by
    name (LiSA vs LISA).
  - Releases stay until removed, and removals are remembered.
- **Listen List:**
  - A CSV/TSV import replaced his spreadsheet.
  - "Feeling lucky" is a slot machine: `buildReel()` picks the winner
    uniformly from the whole list first, and the reel is just decoration.
  - Same-name artists are allowed when matched to different Apple ids (key
    `name#id`).
  - Search shows up to 10 results and closes on an outside click or Esc.
- **Playlist deletion:** right-click in the sidebar, or the trash button in
  the header, with a red confirmation. Calls
  `DELETE /v1/me/library/playlists/{id}`.
- **Home** is a launch pad: Shuffle <playlist he picked> (setting
  `home.shufflePlaylist`; never matched by name, his is called "liked") and
  Continue <restored song>, then one-row shelves (Recently Played, New
  Releases, Listen List with Feeling lucky, Recently Added). Shelves render
  from IndexedDB first and show an inline error with Try again.
  `sourceStore` in player.ts records which collection the queue came from
  (pass `source` to playTracks/shufflePlay) so its card shows an accent pause.
- **Cards** (`MediaCard`): Open and Play are sibling buttons; Play is placed
  over the art with `100cqw` (the card is a size container). Arrow keys move
  between cards (`cardArrowKeys`).
- **Dropdowns:** never use a native `<select>` (Windows draws its open list
  white with washed-out text). Use `components/Select.tsx` (themed popover,
  portalled to the shadow root, flips at window edges, keyboard + filter) or
  `PlaylistSelect` for playlists.
- **Narrow pages:** `.scroll > .page` is a size container. At the minimum
  window with a side panel open the page is ~350px wide; the playlist header
  stacks and the player bar sheds song actions via `@container` rules.
- **Lyrics credits:** "Written by" comes from the TTML `<songwriter>` tags,
  else the song's `composerName`, shown after the last line.
- **Albums start in order:** clicking a song in an album you aren't already
  playing turns shuffle off (`sourceStore` tells which collection is playing).
- **Playlist creation** happens in exactly one place: PlaylistPicker's "New
  playlist" + Done (`membership.newPlaylist`). Each creation is logged to
  localStorage `orchard.createdPlaylists`.
- **"⚡ Tracknack"** is NOT Orchard. It's a third-party DJ service connected
  to his Apple Music account, and it refills a playlist weekly. He needs to
  disconnect it at tracknack.com.

## Testing without his machine

`npm run dev:ui` (or `npx vite --config vite.dev.config.ts --port 5199`)
serves the UI against `src/dev/mock-musickit.ts`. The mock has fake library
playlists, including "Everything" with ~10,700 songs, "Road Trip" and "Late
Night Drives", plus local files (generated tones), lyrics, and search.

Hooks for tests:

| Hook | Effect |
|---|---|
| `window.__mockEmit(name, payload)` | fire any MusicKit event (e.g. `mediaPlaybackError` `{errorCode:"NETWORK_ERROR"}`) |
| `window.__mockDrop = 7` | setQueue drops every 7th song, like Apple does |
| `window.__mockLazyStart = true` | setQueue with startPlaying:false leaves `nowPlayingItem` null |
| `window.__orchardReachable = async () => bool` | fake the connectivity ping |
| `window.__orchardPeak()` | engine input peak |
| `localStorage "mock.auth" = "1"` | start signed in |

The previous workflow drove Electron against that dev server with small
scripts, using `xvfb-run -a electron --no-sandbox script.js` on Linux. Each
script did `webContents.executeJavaScript` into the shadow root
(`document.getElementById('orchard-host').shadowRoot`), sent real input
events, and captured screenshots. On his Windows machine you can just run
`npm run dev:ui` and look, or `npm run start:debug`.

**What the mock can't reproduce:** real MusicKit quirks, DRM, uploaded songs,
Windows window controls, his network. Say so when a fix is only
mock-verified.

## Status

### Working (verified by him or in tests)
- **Playback:** playlists, albums, search, artist pages, library, tabs and
  history; queue view, editing and clearing (fast at 10k+); shuffle that
  keeps the current song; repeat; sleep timer; autoplay; mini and full-screen
  player.
- **Playlist editing:** add/remove anywhere, multi-select, drag reorder with
  undo, delete playlists.
- **Lyrics:** Apple word-synced and line-synced, LRCLIB, click to jump.
- **Audio engine:** EQ, normalization, fades, AutoEQ, crossfeed, output
  device picker.
- **Local files:** the Local Files tab (plays fine there), import to Apple
  Music, drag and drop, .lrc lyrics.
- **Other features:** New tab, Discover, Listen List with the slot machine,
  Last.fm, Discord RPC, tray, start with Windows, desktop shortcut; Cider-style
  UI (notch, floating top bar, settings overlay, resizable panel, seek bar);
  window position/size memory; close button; crash log; connection check
  (Settings → About).

### Known bugs / unverified (check these first)
1. **Imported/uploaded songs silent inside Apple playlists.**
   - The CORS fix (media header injection + the `crossOrigin` src hook) is
     shipped but unconfirmed.
   - Next step: ask for the `[orchard] direct audio URL (uploaded song?)`
     console line (or confirmation that it never appears) and test.
   - If the theory is wrong, the likely next approach is to detect these
     songs and play them outside the engine.
2. **Queue/session save across restarts:** rewritten to IndexedDB plus a
   position record, verified in the mock only. Confirm with him.
3. **Saved song not shown in the bar on startup:** fixed via
   `resourceNowPlaying` + `restoredStart`; verified in the mock only.
4. **Lyrics:** the drift/overlap fix (`translate` vs `transform`) and the
   seek-freeze fix are verified in the mock. He wanted lyrics smoother still;
   the spring constants are tunable in Lyrics.tsx.
5. **Local covers in the queue and full screen:** fixed but unverified with
   his files.
6. **Popular dots:** the 0.7 threshold is a guess. Compare with Apple Music
   on a few albums.
7. **Network:** he saw `ERR_CONNECTION_TIMED_OUT` to several Apple hosts. His
   connection is the likely cause. `disable-quic` is a guess.
8. **Console noise:** `GET /v1/me/ratings/songs/<id>` returns 404 for unrated
   songs. That's normal, not a bug.

### Next / ideas
- **Memory** (~1.1 GB across 9 processes). Discussed but he said not now:
  1. A memory readout in Settings → About (`app.getAppMetrics`).
  2. LRU of in-memory playlist track lists (reload from IndexedDB).
  3. Free caches when minimized or in the tray.
  4. Lighter queue entries.
  5. Riskiest: stop Apple's hidden UI from rendering.
  Avoid V8 heap caps (they cost performance).
- Lyrics translation, more Cider parity polish, and an installer via
  `npm run dist` (not yet used by him).

## Gotchas checklist
- Don't trust MusicKit indexes; match songs by id (`matchesItem`).
- One webRequest listener per event in Electron: extend the existing one.
- Don't put big data in localStorage (shared quota with Apple's origin). Use
  `lib/cache.ts` (IndexedDB).
- Don't use `transform` on lyric lines (use `translate`, because of `scale`).
- Subscribe to `playerStore` with `useStoreSelector(store, s => ...)`, not
  `useStore`: the whole-store hook re-renders on every skip, queue sync and toast.
- Normal builds have no source map (it tripled the injected bundle). Debug
  with `npm run start:debug`.
- Session save: the queue is only rewritten to IndexedDB when its songs change
  (`chooseWindow`/`sameWindow`); a song change only updates `session.pos.v2`.
- Loudness measurements live in IndexedDB (`audio.loudness.v2`, LRU, 4,000
  songs); the old localStorage copy is migrated and removed.
- The main-process local cover cache is capped at 48 MB (LRU).
- Avoid O(n²) on playlists and the queue (Sets/Maps keyed by id; batch queue
  edits with `queueBatch`).
- The page's `beforeunload` blocks closing; it's handled in main.
- After main-process changes he must fully quit (tray too) and restart.
- When renaming files, make sure stale copies are removed on his machine.
