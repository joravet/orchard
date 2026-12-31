# Orchard features

A detailed guide to what Orchard does and where the code lives. For setup, see the [README](../README.md).

## How playlist playback works (and why it's reliable)

Wrappers often break playlists by handing MusicKit a playlist id and trusting it. `state/player.ts` does this instead:

1. **Loads every track.** The API pages at 100, so `fetchAll()` follows `next` links until the whole playlist is loaded.
2. **Drops unplayable tracks** (greyed-out or region-locked) before queueing, so one dead track can't stall the queue.
3. **Shuffles in Orchard itself**, across the full list, keeping your chosen song first. Toggling shuffle mid-song rebuilds the queue around the current track and keeps your position. There may be a tiny gap while the stream restarts.
4. **Tries multiple `setQueue` formats** (`items` → `songs`), then remembers which one worked. You can see and reset this in Settings → Diagnostics.
5. **Recovery watchdogs:**
   - If a track errors, Orchard skips it and shows a toast. After 5 errors in a row it stops and tells you why.
   - If a song ends and MusicKit doesn't advance, Orchard advances itself.
   - If playback stalls while buffering, Orchard nudges it, then skips.

Everything logs to the console with an `[orchard]` prefix (Ctrl+Shift+I).

## Browsing all of Apple Music

- **Search suggestions** appear under the search box as you type: artists, songs, albums and playlists from the whole catalog. Enter opens the full results page. Clicking a song plays it.
- **Artist pages** (`views/ArtistView.tsx`) for any artist: latest release, top songs, albums, singles & EPs, live albums, compilations, appears on, playlists, similar artists, about. Shelf titles with › open "See All". Library artists jump to their full Apple Music page.
- **Albums and playlists** from the catalog open like your own. **Add to Library** is in the header, and songs have it in their right-click menu.
- Artist and album names in track rows and the player bar are links.

## Editing playlists

- **Add/remove anywhere:** hover a song and click the ⊕ button (or right-click → *Add to Playlist…*). The popover shows which of your playlists already contain the song ("Saved in") and marks changes to make (add to or remove from any playlist, or a new playlist). **Done** applies them; Cancel, Esc or clicking outside discards them.
- **Several songs at once:** click a song to select it, **Ctrl+click** to add or remove more, **Shift+click** for a range, **Ctrl+A** for all. A bar above the list offers *Add to Playlist*, *Play Next* and *Play Later*; right-click any selected song for the full menu (every action applies to all of them). In the playlist popover, a dash means some of the songs are already in that playlist. **Esc** or clicking elsewhere clears the selection.
- **Whole album or playlist:** the **Add to Playlist** button next to Play/Shuffle adds every song on the page.
- **Reorder by dragging:** in your own playlists sorted by *Playlist Order* (either direction) with no search active, drag a song (or a multi-selection) to a new spot; a red line shows where it will land, and dragging near the top/bottom edge scrolls. **Ctrl+Z** undoes the last move. Apple's API has no "move" call, so Orchard saves the new order the way Apple's web player does: it replaces the playlist's track list in one request (`PUT /v1/me/library/playlists/{id}/tracks`), keeps a local backup of the previous order first, and checks the song count afterwards.
- **Songs added from Orchard** are cached under their Apple Music id until Apple assigns library ids; a few seconds after adding, Orchard reads just the end of the playlist and swaps in the real entries.
- **The popover** opens centered on where you clicked and always stays fully inside the window. Drag it by its header to move it.
- **Library:** *Add to Library* on an album or Apple Music playlist turns into *✓ In Library*; click it again (it shows *Remove*) to take it back out, after a confirmation.
- **Songs you just added, then remove:** Apple can only delete a playlist entry by its library id, which a freshly added song doesn't have in Orchard's cache yet. Orchard re-downloads that playlist once to get the real ids and retries, instead of failing with "500 Unable to delete tracks".
- **Remove from Playlist works under any sort or search.** Removal is by song id, never by position (`state/membership.ts`, `musickit/edit.ts`).
- **The membership index** is built in the background from cached playlists (`lib/ids.ts` → `MembershipIndex`). Only playlists whose `lastModifiedDate` changed are refetched. Edits made in Orchard update the cache and index immediately, without refetching.

## Playlist cleanup

Orchard looks through your own playlists for songs that can't be played any more, are in there more than once, or nearly always get skipped. A dot next to a playlist in the sidebar means there's something new to look at; the playlist page shows **"N to review"**.

- **Nothing changes by itself.** You choose per song, then press **Apply**. **Undo** puts the playlist back exactly as it was. Removed songs stay in your library.
- **Unavailable songs:** Orchard looks for the same song (title, artist and length) on Apple Music and offers it as a replacement, in the same spot.
- **Duplicates:** the exact same song twice, or "probably the same song": same title, artist and length from different releases, such as a single and its album. One copy always stays.
- **Often skipped:** songs where you pressed Next before the middle at least three times, and at least three out of four times they came up. Skipping a song right away counts too.
- **Not played lately:** songs you haven't played since Orchard started counting. It needs about three months of counting first.
- Skips are only counted in Orchard, because Apple doesn't share them. Plays on other devices are picked up from Apple's Recently Played. The counts stay on your PC.
- You can open the review any time: right-click a playlist in the sidebar → **Clean Up…**
- **Keep and don't mention again** hides something you want as it is.
- If the playlist changed in the meantime (on your phone, for example), nothing is sent and you're asked to look again.

## Queue

Open it with the queue button (top right).
- **Shuffle and repeat** toggles sit in the toolbar.
- **"N items" pill:** click it once (it turns into a trash can), then click again to clear Up Next.
- **History:** the badge next to Now Playing shows previously played songs.
- **Up Next rows:** hover a row for play (artwork), remove (red ⊖) and **…** (the song menu). Right-click or double-click works too.
- **Reorder:** drag a song in Up Next to a new spot (Esc cancels).
- **Footer:** shows time left in the queue and when it ends.

MusicKit has no public "remove from queue" API, so `removeFromQueue` tries MusicKit's own methods first. If they fail, it rebuilds the queue around the current song.

## Tabs

**+** in the top-right control pill (or Ctrl+T) opens a new tab. The tab strip appears in the center of the top bar once two or more tabs are open; hover a tab to see its ×. Each tab keeps its own back/forward history and scroll positions.
- **Open in a new tab:** Ctrl+click or middle-click a sidebar item or card, or right-click it → *Open in New Tab*.
- **Close:** Ctrl+W or middle-click the tab. **Switch:** Ctrl+Tab.
- **Reorder:** drag a tab left or right.
- Open tabs are restored on the next launch.

## Listen List, Discover, Last.fm

- **Listen List** (sidebar): artists you want to check out, without following them in Apple Music. Add from the search box or the *Listen List* button on any artist page. Each artist is matched to Apple Music for artwork and a one-click *Play top songs*. **Feeling lucky** spins a slot-machine reel and stops on an artist drawn at random from your whole "To listen" list (the names flying past are just a random handful for show).
- **Discover** (New page): artists you don't have yet, scored by how many of your most-played artists point to them, using Apple Music's similar artists, plus Last.fm's similarity scores when a Last.fm API key is set. Refreshes weekly; "×" hides an artist for good, "+ Listen List" saves it.
- **Last.fm** (Settings → Last.fm): scrobbling for Apple Music and local files ("now playing", scrobble at half the song or 4 minutes, offline queue), optional love sync. You create a free API key; the secret is stored and used only in the main process (`src/main/lastfm.ts`).
- **Headphone correction** (Settings → Equalizer): AutoEQ profiles for thousands of headphones (or paste any EqualizerAPO `ParametricEQ.txt`), applied as up to 10 parametric filters before your EQ.

## Stats

**Stats** in the sidebar shows how much you listened and to what, by year and by month: hours, average day, different songs and artists, and your top songs, artists, albums and genres. Click a bar in the chart to see one month. Top songs can be played, shuffled or added to a playlist.

- The numbers are the ones Apple Music keeps for your account, so listening **outside Orchard counts too**. If a device is missing, check that "Use Listening History" is on in its Music settings.
- Apple counts plays with some delay; the page says which play is the latest one counted.
- Apple doesn't publish the running month. Its hours are worked out from the year's total and drawn as a striped bar; its lists appear when the month is over.
- Orchard saves a copy a little after it starts, so past months and years stay even if Apple drops them. Signing out removes the copy.

## Launching Orchard like a normal app

```powershell
npm run shortcut
```

creates an **Orchard** shortcut on your Desktop and in the Start menu (right-click it → *Pin to taskbar* for one click), with the app icon and a global keyboard shortcut **Ctrl+Alt+O**. Opening Orchard while it's already running just brings the window forward. The shortcut runs the last build, so after an update run `npm run build` as usual. Settings → General also has **Start with Windows**, **Start hidden in the tray** and **Close to tray**; the tray icon has play/pause, next and previous.

## Updates

The installed app checks this project's GitHub releases for a newer version (`main/update.ts`, plain logic in `main/updateRules.ts`). Settings → About → Updates shows the version, the release notes as plain text, **Download**, progress and **Restart and update**; the sidebar shows a small hint. Nothing downloads without a click. See "Updating" in the [README](../README.md).

In `npm run dev:ui`, `window.__mockUpdate(name)` in the console fakes each state: `available`, `downloading`, `ready`, `latest`, `offline`, `none`, `limited`, `badfile`, `dev`.

## Local files

**Local Files** (sidebar) plays music folders on your PC directly, in their original quality: FLAC/WAV stay lossless and still go through Orchard Audio (normalization, EQ, fades). Each song shows its format (e.g. *FLAC 24/96*). Lyrics come from a `.lrc` file next to the song, or LRCLIB. Add folders there or in Settings → Local Files, or **drag files/folders anywhere onto Orchard**.

**Import to Apple Music** (drag-and-drop, the Local Files buttons, or a song's right-click menu) copies songs into Apple Music's *Automatically Add to Apple Music* folder; the Apple Music app (when running, with Sync Library on) imports and uploads them, so they appear in Orchard and on your phone. Orchard finds that folder automatically, or you can choose it in Settings → Local Files.

Files are served to the page only from the folders you added (`orchard-local://`, `src/main/local.ts`). ALAC and AIFF can't be decoded by Chromium, so those are import-only.

## More

- **Fades per context:** Settings → Audio → *Use fades for* (albums, playlists, library, artist pages, radio, local files, everything else), a fade curve, and *Skip silent endings*. Two players take turns (`src/ui/engine/`), so songs can overlap. *DJ-style transitions* let only one song have the bass at a time. Radio stations still use Apple's single player.
- **Sleep timer** (moon button in the player bar), **Autoplay** similar music when the queue ends, **Resume where you left off**, optional song-change notifications.
- **Discord Rich Presence:** Settings → Discord (needs a free Discord application ID; instructions there).
- **Headphone crossfeed** (Settings → Equalizer) and "Dolby Atmos / Lossless available" badges on albums (those formats play in Apple's own apps; web players get 256 kbps AAC).

## Audio (Settings → Audio / Equalizer)

Orchard can route Apple Music's audio through its own Web Audio engine ("Orchard Audio", `state/audio.ts`):

```
element → normalize → fade → pre-amp → 10-band EQ → stereo width → limiter → volume → output
              └→ K-weighted loudness meters
```

- **Audio quality:** High (256 kbps AAC, Apple's best for web players) or Data saver (64 kbps), via MusicKit's `bitrate`. Lossless and Dolby Atmos aren't offered to web players, so there's no toggle for them.
- **Audio normalization + loudness target** (-18 … -6 LUFS, presets Dynamic/Apple/Balanced/Loud/Maximum): loudness is measured live with BS.1770 gating (`lib/loudness.ts`) and remembered per song, so known songs start at the right level. Boost is capped at +12 dB and a limiter (peak protection) stops clipping.
- **Exponential volume curve:** finer control at low volume (works with or without the engine).
- **Fade between songs** (0–12 s) and **smooth pause & skip**. See *Fades per context* above for how songs overlap.
- **Equalizer:** 10 bands with presets and an automatic pre-amp; double-click a band to reset it.
- **Stereo width** (mono … 160%) and **playback speed** (0.5–1.5×, with or without keeping pitch).
- **Safety:** if the engine only hears silence (e.g. a machine where Web Audio can't read the DRM stream), it turns itself off and reloads; Settings shows a "Try again" button. In DevTools, `__orchardAudio.get()` shows the engine's state.

## Look & feel

Inter (bundled, works offline), Lucide icons, a floating content panel, pill buttons, and an ambient glow taken from the playing song's artwork (`state/ambient.ts`, `lib/palette.ts`). Settings → Appearance controls the accent color, the glow and its intensity, the blurred artwork behind headers, and compact song rows. The sidebar's Library / Pinned / Playlists sections collapse with a click.

## Searching inside a playlist

Each word you type must match the **start** of a word in the title, artist or album, so "me or sum" finds *Me or Sum*, not every song containing "some" or "for". Songs whose title starts with what you typed come first, then songs where it starts the artist or album, then phrase matches, then the rest (each group in the list's order). Apostrophes are ignored ("dont" finds *Don't*), and Japanese/Chinese/Korean text uses substring matching.

## Lyrics

The **lyrics button** in the top-right pill opens the lyrics panel. The full-screen player shows lyrics beside the artwork. Lyrics glide with the song like Apple Music and Cider (lines below the current one follow a beat later), word-timed lyrics fill in syllable by syllable, line-timed lyrics light up the whole line, and intros/instrumental breaks show "• • •". Click a line to jump to it. Scroll yourself and auto-scroll pauses for 3 seconds.

MusicKit only reports playback time in whole seconds, which is why a naive highlight jumps once a second. `lib/clock.ts` reads the audio element's precise time when it can and otherwise interpolates between MusicKit's ticks, so the fill moves every frame.

**Romanized** and **Translation** buttons appear above the lyrics when Apple has those versions of the song. They add a line in Latin letters and/or English under each line, and Orchard remembers which ones you want.

Sources, in order (`musickit/lyrics.ts`); the badge in the panel header shows which one was used:
1. Apple Music word-by-word (`syllable-lyrics`)
2. Apple Music line-by-line (`lyrics`)
3. [LRCLIB](https://lrclib.net): free and open, with no key needed. It looks up by title, artist, album and duration, then falls back to a search. Requests go through the main process.
4. Plain, unsynced text when that's all there is.

## New

The **New** page in the sidebar lists recent releases from artists you actually listen to. Pick your main playlist; every artist with at least N songs in it (default 6, i.e. "more than 5") is checked every few hours while Orchard is open or in the tray (every 4 by default, or 2, 8, 12 or 24). Each check looks back 30 days, so late additions still turn up. It lists albums and singles, plus new songs your artists are featured on (optional) and songs already out from an upcoming album. Use **Check now** to run it any time.

Artists are matched by the artists Apple credits on *your* songs, not by name, so two artists with the same name (LiSA the Japanese singer vs. LISA from BLACKPINK) don't get mixed up. Name search is only a fallback, preferring the exact spelling. The first check after updating drops any releases that came from a wrongly matched artist.

Releases **stay on the list until you remove them** (hover a release → ×), so nothing disappears if you miss a week. Removed releases never come back on later checks; *Show removed* at the bottom lets you restore one. Each release shows whether its songs are already in your main playlist ("✓ In …" or "3 of 10 in …"), and **Remove N already in …** clears all the fully-added ones in one go. Hover → ⊕ adds a release to any playlist. The list keeps the newest 500 releases, grouped by release week; the sidebar badge counts unseen ones. Below that are Apple Music's top charts.

## Layout

- **Search** sits at the top of the left sidebar. If the sidebar is hidden, a compact search box appears in the top bar.
- The **sidebar button** (top left) hides or shows the left sidebar. The **queue button** (top right) does the same for the queue.
- The **player bar** floats over the bottom of the page, between the sidebars. It widens when they're closed and drops minor buttons when space is tight. Hovering or dragging a volume slider shows the percentage above the cursor. When the volume slider doesn't fit, the volume button opens a slider over the now-playing card (like Cider); click anywhere else or press Esc to close it.
- **Album/playlist header:** when space is tight, *Add to Playlist* and *Add to Library* shrink to round icon buttons (hover for the label).
- **Long names:** hover any truncated name (songs, artists, albums, playlists, tabs) to scroll it and see a tooltip with the full name (`components/Marquee.tsx`).
- **Songs with several artists:** clicking the artist name (in a row, the player bar or *Go to Artist*) shows a menu to pick one.

## Player bar

- **Top row:** elapsed time, seek bar, time remaining.
- **Bottom row:**
  - shuffle, previous, play/pause, next, repeat
  - **+** add the current song to playlists, **☆** love it, queue toggle
  - the now-playing card: title, album and artist are all links, and the artwork opens the full-screen player
  - mini player, volume (scroll wheel works), audio output picker (speakers/headphones), full-screen player
- **Mini player:** a small always-on-top window. **⤢** returns to the full window.
- **Full-screen player:** **Esc** closes it.

## Navigation

Back and Forward restore the scroll position of each page, even in an 11,000-song playlist. New pages open at the top.

## Shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| Ctrl+→ / Ctrl+← | Next / previous |
| Ctrl+F | Search inside the open playlist/album (global search elsewhere) |
| Ctrl+L | Global search |
| Alt+← / Alt+→, mouse side buttons | Back / forward |
| Ctrl+Shift+A | Show/hide Apple's underlying page (debugging) |
| Ctrl+Shift+I / F12 | DevTools |
| F5 / Ctrl+R | Reload |

## Debugging tips

- **"Connecting to Apple Music…" never finishes:** press Ctrl+Shift+A to see Apple's page. If it's blank or erroring, the problem is the page itself (network, region), not Orchard.
- **Previews only:** run `npm run vmp:dev` and restart.
- **Widevine "Missing" in Settings:** the CDM downloads from Google on first launch, so check your firewall or proxy and restart.
- **Songs start slowly or stop mid-way:** Settings → About → **Connection check** times each Apple server Orchard needs. Failed network requests are also printed to the console as `[orchard:net] network error: <host> <error>`. When the connection drops, Orchard pauses, shows "Reconnecting…", and resumes the same song once Apple is reachable again.
- **The window closed/reloaded by itself:** Orchard logs crashes and reloads to `orchard-events.log` in its data folder (`%APPDATA%\Orchard`), and crash dumps stay local in `Crashpad`. After a renderer crash it reloads and resumes the song where it was.
- **Window position/size** is remembered in `window-state.json` (same folder). If a monitor is unplugged it opens on the main one instead.
- **A track won't play:** check the console for `setQueue strategy ... failed` or `playback error` lines.
