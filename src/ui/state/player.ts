/**
 * Orchard's playback engine.
 *
 * Playlist reliability is the #1 goal, so instead of handing MusicKit a
 * playlist id and hoping, we:
 *   1. load *every* track with paging (see fetchAll),
 *   2. drop tracks Apple marks unplayable before they can stall the queue,
 *   3. do shuffle ourselves so the whole playlist is shuffled, not one page,
 *   4. try several setQueue formats and remember the one that works,
 *   5. watch for errors / stalls / missed auto-advance and recover.
 */
import { mk } from "../musickit/bridge";
import { PlaybackState, RepeatMode, type MKMediaItem, type MusicKitInstance, type Resource } from "../musickit/types";
import { artworkUrl, isPlayable, moveItem, preparePlayable, shuffleKeepFirst, songId } from "../lib/queue";
import { forgetStats } from "./stats";
import { createStore, loadSetting, saveSetting } from "./store";
import { cacheGet, cacheSet, slimTrack } from "../lib/cache";
import { chooseWindow, findInQueue, matchesItem, planUpNext, sameWindow, type SaveWindow } from "../lib/playqueue";
import { applePlaybackTime, applyVolume, enginePeak, engineRoutes, ensureAudible, fadeBack, fadeOutQuick, noteEngineMix, onTime, onTrackChange, setEngineDriven, setPlayContext, setTransport, transitionHooks, type Transport } from "./audio";
import { localFileUrl, localArtUrl } from "../native";
import { safeText } from "../engine/levels";
import { startEngine } from "../engine/start";
import type { PlaybackEngine } from "../engine/types";

export type NowPlaying = {
  id: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string; // url template
  albumId?: string;
  explicit?: boolean;
  /** Apple's artwork background color (hex, no #), when known. */
  bgColor?: string;
};

export type QueueEntry = {
  id: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  /** milliseconds */
  duration: number;
  explicit: boolean;
};

export type PlayerState = {
  ready: boolean;
  authorized: boolean;
  playbackState: number;
  isPlaying: boolean;
  nowPlaying: NowPlaying | null;
  queue: QueueEntry[];
  position: number;
  shuffle: boolean;
  repeat: number;
  volume: number;
  context: PlayContext;
  /** "apple" = MusicKit is playing; "local" = Orchard's local-file player. */
  mode: "apple" | "local";
  busy: boolean;
  notice: string | null;
};

export const playerStore = createStore<PlayerState>({
  ready: false,
  authorized: false,
  playbackState: 0,
  isPlaying: false,
  nowPlaying: null,
  queue: [],
  position: -1,
  shuffle: loadSetting("shuffle", false),
  repeat: 0,
  volume: loadSetting("volume", 0.8),
  context: loadSetting<PlayContext>("lastContext", "other"),
  mode: "apple",
  busy: false,
  notice: null,
});

/** Which playlist/album the current queue was started from (cards show it as playing). */
export const sourceStore = createStore<{ id: string | null }>({ id: loadSetting<string | null>("playSource", null) });
// Kept with the session, so after a restart the restored queue's card still shows it's playing.
sourceStore.subscribe(() => saveSetting("playSource", sourceStore.get().id));

/** Time updates ~4x/sec, so they live in their own store to avoid re-rendering the app. */
export const timeStore = createStore({ time: 0, duration: 0 });

const log = (...args: unknown[]) => console.log("%c[orchard]", "color:#ff375f", ...args);

// ---------------------------------------------------------------------------
// Who plays: Orchard's two-player engine, or the page's own MusicKit
// ---------------------------------------------------------------------------
//
// The engine plays every Apple Music queue. The page's MusicKit still plays
// stations (only it can fetch a station's next songs) and takes over
// everything if the engine can't start.

let engine: PlaybackEngine | null = null;
let engineDriving = false;

/** Local files play in the engine too, next to Apple Music songs (else: the player further down, on their own). */
const filesOnEngine = () => !!engine && !localDirect;

/** Whoever plays Apple Music right now. (The engine has the same playback controls as MusicKit.) */
const playback = (): MusicKitInstance => (engineDriving && engine ? (engine as unknown as MusicKitInstance) : mk());
/** The two-player engine is playing (not local files, not a station). */
const onEngine = () => engineDriving && !isLocalMode();

/** Hand playback to the engine or back to the page's MusicKit; the other one goes quiet. */
function driveWithEngine(on: boolean): void {
  if (!engine || on === engineDriving) return;
  const before = playback();
  engineDriving = on; // first: events from the one going quiet are ignored from here on
  setEngineDriven(onEngine());
  playback().repeatMode = playerStore.get().repeat;
  try {
    void Promise.resolve(on ? before.pause() : before.stop()).catch(() => {});
  } catch {
    /* it wasn't playing */
  }
}

let engineStart: Promise<void> | null = null;
/** Starts the engine once (needs a signed-in account). Without it, everything plays as before. */
function engineReady(): Promise<void> {
  engineStart ??= startEngine({ holdAtEnd: () => sleepEndOfSong, onSilentFiles: playFilesDirectly }).then((e) => {
    if (!e) return;
    engine = e;
    listenTo(e as unknown as MusicKitInstance);
  });
  return engineStart;
}

/** For the "Right now" line in Settings: how the engine moved on to this song. */
function noteChange(): void {
  const c = engine?.debug().lastChange as { kind?: string; seconds?: number } | null | undefined;
  if (c) console.info(`[orchard] engine: ${c.kind}${c.seconds ? ` (${c.seconds.toFixed(1)} s)` : ""}`);
  if (c?.kind === "crossfade" && c.seconds) noteEngineMix("overlap", c.seconds);
  else if (c?.kind === "loaded after the end" || c?.kind === "slow start") noteEngineMix("none", 0, "the next song wasn't ready in time");
}

// The engine does its own short fades on pause, resume and skip.
const quickFadeOut = (ms?: number): Promise<void> => (onEngine() ? Promise.resolve() : fadeOutQuick(ms));
const quickFadeBack = (): void => {
  if (!onEngine()) fadeBack();
};

// ---------------------------------------------------------------------------
// Notices (small toast in the UI)
// ---------------------------------------------------------------------------

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
export function notify(message: string, ms = 4000): void {
  playerStore.set({ notice: message });
  clearTimeout(noticeTimer);
  // Long messages get a little longer to read, but nothing lingers past 5s.
  const cap = ms >= 10_000 ? 8000 : 5000; // only setup warnings stay longer
  const time = Math.min(cap, Math.max(ms > 4000 ? 3500 : ms, 1800 + message.length * 25));
  noticeTimer = setTimeout(() => playerStore.set({ notice: null }), time);
}

/** Click a toast to dismiss it. */
export function dismissNotice(): void {
  clearTimeout(noticeTimer);
  playerStore.set({ notice: null });
}

// ---------------------------------------------------------------------------
// Queue loading
// ---------------------------------------------------------------------------

type Strategy = { name: string; build: (list: Resource[]) => Record<string, unknown> };

const STRATEGIES: Strategy[] = [
  // MusicKit v3 accepts API resource objects directly - keeps library-only
  // tracks (uploads, matched songs) playable.
  { name: "items", build: (list) => ({ items: list }) },
  // Plain ids - library ("i.") or catalog ids.
  { name: "songs", build: (list) => ({ songs: list.map(songId) }) },
];

/** The original (unshuffled) list behind the current queue, for shuffle toggling. */
let currentContext: Resource[] | null = null;

function orderedStrategies(): Strategy[] {
  const preferred = loadSetting<string | null>("queueStrategy.v2", null);
  return [...STRATEGIES].sort((a, b) => (a.name === preferred ? -1 : b.name === preferred ? 1 : 0));
}

const isInterruptedPlay = (err: unknown) =>
  (err as { name?: string })?.name === "AbortError" || /interrupted by a new load|interrupted by a call to pause/i.test(String((err as { message?: string })?.message ?? err));

async function loadQueue(list: Resource[], startWith: number): Promise<boolean> {
  if (engine) {
    driveWithEngine(true);
    playerStore.set({ busy: true });
    try {
      // (A song that won't play arrives as a playback error, like any other.)
      await engine.setQueue({ items: list, startWith, startPlaying: true });
    } finally {
      playerStore.set({ busy: false });
    }
    return true;
  }
  const m = playback();
  // Someone else took over while this was loading (the engine got ready, a
  // local file): MusicKit would still start its song underneath.
  const replaced = async () => {
    if (playback() === m && !isLocalMode()) return false;
    await Promise.resolve(m.stop()).catch(() => {});
    return true;
  };
  playerStore.set({ busy: true });
  try {
    try {
      // We handle shuffle ourselves; MusicKit's own shuffle would reorder again.
      m.shuffleMode = 0;
    } catch {
      /* read-only in some builds */
    }
    for (const strategy of orderedStrategies()) {
      try {
        // Load without starting, then start the right song exactly once.
        // (Starting immediately and then correcting meant two loads, a slow
        // start, and "play() was interrupted" errors.)
        try {
          await m.setQueue({ ...strategy.build(list), startWith, startPlaying: false });
        } catch (err) {
          if (!isInterruptedPlay(err) || !(m.queue?.length ?? 0)) throw err;
        }
        if (await replaced()) return false;
        const length = m.queue?.length ?? m.queue?.items?.length ?? 0;
        if (length === 0) throw new Error("queue came back empty");
        if (length < list.length) log(`queue: ${length}/${list.length} tracks accepted via "${strategy.name}"`);
        saveSetting("queueStrategy.v2", strategy.name);
        // Apple drops songs it can't play, so the queue can be shorter than the
        // list and indexes shift (e.g. song 1039 of 1044 is item 1022 of 1026).
        // Find the song itself rather than trusting the index.
        const want = list[startWith];
        const items = m.queue?.items ?? [];
        const at = findInQueue(want, items, startWith);
        const target = at >= 0 ? at : Math.min(startWith, length - 1);
        if (m.queue.position !== target || !m.nowPlayingItem) await m.changeToMediaAtIndex(target);
        if (await replaced()) return false;
        if (!m.isPlaying) await m.play().catch((err: unknown) => {
          if (!isInterruptedPlay(err)) throw err;
        });
        if (await replaced()) return false;
        log(`queue loaded: ${length} tracks via "${strategy.name}", starting at ${target}${target !== startWith ? ` (list index ${startWith})` : ""}`);
        return true;
      } catch (err) {
        if (await replaced()) return false;
        log(`setQueue strategy "${strategy.name}" failed:`, err);
      }
    }
    notify("Couldn't start playback - check the console (Ctrl+Shift+I) for details.");
    return false;
  } finally {
    playerStore.set({ busy: false });
  }
}

/**
 * Play a list of tracks (a playlist, album, search results...).
 * `startIndex` refers to the original `tracks` array.
 */
/** What a queue was started from (for "fade only on albums", autoplay...). */
export type PlayContext = "album" | "playlist" | "library" | "artist" | "station" | "song" | "local" | "other";

/** Guess the context when the caller didn't say: one album's songs -> "album". */
function inferContext(tracks: Resource[]): PlayContext {
  if (tracks.length <= 1) return "song";
  const a = tracks[0].attributes;
  // Same album name is enough: compilations and songs with guests ("feat.")
  // have different artists on every track but are still one album.
  const sameAlbum = !!a?.albumName && tracks.every((t) => t.attributes?.albumName === a.albumName);
  return sameAlbum ? "album" : "other";
}

export function setContext(context: PlayContext): void {
  playerStore.set({ context });
  saveSetting("lastContext", context);
  // "song" plays use the "Everything else" fade setting.
  setPlayContext(context === "song" ? "other" : context);
}

export async function playTracks(
  tracks: Resource[],
  startIndex = 0,
  opts: { shuffle?: boolean; context?: PlayContext; /** playlist/album id the tracks came from */ source?: string } = {}
): Promise<void> {
  cancelNetRecovery();
  sourceStore.set({ id: opts.source ?? null });
  pendingSeek = null; // a restored session's position belongs to that song only
  restoredStart = null;
  noteUserChange();
  holdPlaying();
  const files = tracks.some((t) => t.type === "local-songs");
  if (files && !filesOnEngine() && tracks.some((t) => t.type !== "local-songs")) {
    // Without the engine they can't share a queue: leave the files out.
    tracks = tracks.map((t) => (t.type === "local-songs" ? { ...t, attributes: { ...t.attributes, playParams: undefined } } : t));
  } else if (files && !filesOnEngine()) {
    setContext(opts.context ?? "local");
    return playLocal(tracks, startIndex, opts.shuffle);
  }
  setContext(opts.context ?? inferContext(tracks));
  stopLocal();
  const { list, start } = preparePlayable(tracks, startIndex);
  if (list.length === 0) {
    notify(files ? "These files can't be played here (ALAC/AIFF). Import them to Apple Music instead." : "None of these tracks are playable in your region.");
    return;
  }
  const shuffle = opts.shuffle ?? playerStore.get().shuffle;
  if (opts.shuffle !== undefined) setShuffleFlag(opts.shuffle);
  currentContext = list;
  const ordered = shuffle ? shuffleKeepFirst(list, list[start]) : list;
  await loadQueue(ordered, shuffle ? 0 : start);
}

/** Goes up with every station asked for: only the latest one starts. */
let stationRequest = 0;

/** Play an Apple Music station ("ra.<songId>" for a song's radio). */
export async function playStation(stationId: string): Promise<void> {
  // Like every other play path: forget the restored song and any outage resume,
  // or the next Play / reconnect would jump to that index inside the station.
  cancelNetRecovery();
  pendingSeek = null;
  restoredStart = null;
  noteUserChange();
  holdPlaying();
  stopLocal();
  setContext("station");
  sourceStore.set({ id: null });
  currentContext = null;
  driveWithEngine(false);
  const m = playback();
  const mine = ++stationRequest;
  await m.setQueue({ station: stationId, startPlaying: true });
  if (playback() !== m || isLocalMode()) {
    // You started something else while the station was loading.
    await m.stop();
    return;
  }
  if (mine !== stationRequest) return;
  await m.play();
}

/** "Shuffle" button: random start + shuffled order. */
export function shufflePlay(tracks: Resource[], context?: PlayContext, source?: string): Promise<void> {
  const playable = tracks.filter((t) => t.attributes?.playParams);
  if (!playable.length) return playTracks(tracks, 0, { context, source });
  const pick = playable[Math.floor(Math.random() * playable.length)];
  return playTracks(tracks, tracks.indexOf(pick), { shuffle: true, context, source });
}

export async function playNext(track: Resource): Promise<void> {
  if (localQueueAdd([track], "playNext")) return;
  await addToQueue(track, "playNext");
  notify(`Playing next: ${track.attributes?.name ?? "track"}`, 2500);
}

export async function playLater(track: Resource): Promise<void> {
  if (localQueueAdd([track], "playLater")) return;
  await addToQueue(track, "playLater");
  notify(`Added to queue: ${track.attributes?.name ?? "track"}`, 2500);
}

/** Queue several songs, keeping their order. */
export async function queueMany(tracks: Resource[], method: "playNext" | "playLater"): Promise<void> {
  const playable = tracks.filter(isPlayable);
  if (!playable.length) return notify("None of these songs are available.");
  if (localQueueAdd(playable, method)) return;
  if (isLocalMode()) return notify("Apple Music songs can't join a local-files queue yet.");
  const m = playback();
  if (!m.queue?.length) {
    await playTracks(playable, 0);
  } else {
    try {
      await m[method]({ items: playable });
    } catch {
      // One at a time; "play next" inserts in reverse so the order is kept.
      const seq = method === "playNext" ? [...playable].reverse() : playable;
      for (const t of seq) await addToQueue(t, method);
    }
  }
  const n = playable.length;
  notify(method === "playNext" ? `Playing next: ${n} song${n === 1 ? "" : "s"}` : `Added ${n} song${n === 1 ? "" : "s"} to the queue`, 2500);
}

async function addToQueue(track: Resource, method: "playNext" | "playLater"): Promise<void> {
  if (isLocalMode()) {
    notify("Apple Music songs can't join a local-files queue yet. Play it directly instead.");
    return;
  }
  const m = playback();
  if (!m.queue?.length) {
    await playTracks([track]);
    return;
  }
  try {
    await m[method]({ items: [track] });
  } catch {
    await m[method]({ song: songId(track) });
  }
}

// ---------------------------------------------------------------------------
// Transport controls
// ---------------------------------------------------------------------------

// Skips briefly pass through paused/loading states. Keep showing "playing"
// through the change so the play button doesn't flicker.
let transitionUntil = 0;
let transitionTimer: ReturnType<typeof setTimeout> | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let holdFrom: string | null = null;
/** Called just before anything moves to another song while music is playing. */
export function holdPlaying(ms = 8000): void {
  if (!playerStore.get().isPlaying && !holding()) return;
  if (!holding()) holdFrom = playerStore.get().nowPlaying?.id ?? null;
  clearTimeout(settleTimer); // another skip on top of one in progress: keep holding
  transitionUntil = Date.now() + ms;
  clearTimeout(transitionTimer);
  // If the next song never starts, fall back to the real state.
  transitionTimer = setTimeout(() => {
    transitionUntil = 0;
    const real = isLocalMode() ? !!localEl && !localEl.paused : playback().isPlaying;
    playerStore.set({ isPlaying: real });
  }, ms + 50);
}
function endHold(): void {
  transitionUntil = 0;
  holdFrom = null;
  clearTimeout(transitionTimer);
  clearTimeout(settleTimer);
}
/**
 * "Playing" only ends the hold once a new song is playing and stays playing
 * for a moment. Skipping twice quickly briefly starts the song in between;
 * ending the hold there would flash the play button on the second change.
 */
function playingReached(): void {
  if (!holding()) return;
  if ((playerStore.get().nowPlaying?.id ?? null) === holdFrom) return;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    const playing = isLocalMode() ? !!localEl && !localEl.paused : playback().isPlaying;
    if (playing) endHold();
  }, 700);
}
/** Anything other than "playing" while a hold is settling: keep holding. */
function notPlayingDuringHold(): void {
  if (holding()) clearTimeout(settleTimer);
}
const holding = () => Date.now() < transitionUntil;

transitionHooks.beforeSkip = () => holdPlaying();
transitionHooks.overlapBlocked = () => {
  if (sleepEndOfSong) return "the sleep timer stops after this song";
  if (playerStore.get().repeat === RepeatMode.one) return "repeat one is on";
  if (netRecovery) return "the connection is being restored";
  return null;
};

export async function togglePlay(): Promise<void> {
  if (restoring) {
    // The saved song is shown but the player is still starting: do it then.
    playAfterRestore = !playAfterRestore;
    playerStore.set({ isPlaying: playAfterRestore });
    return;
  }
  // The button shows "pause" while the next song loads, so that's what it does.
  const loadingShownAsPlaying = onEngine() && playerStore.get().isPlaying && playback().playbackState === PlaybackState.loading;
  endHold();
  if (restoredStart && !isLocalMode()) {
    // First play after a restart: start exactly the saved song (pendingSeek moves it to the saved spot).
    const { index } = restoredStart;
    restoredStart = null;
    const m = playback();
    try {
      if (m.queue?.position !== index || !m.nowPlayingItem) await m.changeToMediaAtIndex(index);
      if (!m.isPlaying) await m.play();
    } catch (err) {
      log("couldn't start the restored song", err);
      await m.play().catch(() => {});
    }
    return;
  }
  if (netRecovery && !isLocalMode()) {
    // Pressing play during an outage: try right away, same song, same spot.
    const r = netRecovery;
    cancelNetRecovery();
    const m = playback();
    try {
      if (r.pos >= 0 && !onEngine()) await m.changeToMediaAtIndex(r.pos); // (the engine still has the song and the spot)
      if (r.time > 2 && !onEngine()) pendingSeek = { id: m.nowPlayingItem?.id ?? "", time: r.time };
      await m.play();
    } catch (err) {
      log("manual resume failed", err);
    }
    return;
  }
  if (isLocalMode()) {
    const el = localElement();
    if (!el.paused) {
      await quickFadeOut();
      el.pause();
    } else if (localQueue.length) {
      await el.play().catch(() => {});
      quickFadeBack();
    }
    return;
  }
  const m = playback();
  if (m.isPlaying || loadingShownAsPlaying) {
    await quickFadeOut(); // smooth pause (when enabled)
    await m.pause();
  } else if (m.queue?.length) {
    await m.play();
    quickFadeBack();
  }
}

/** Told when you press Next, while the song you're leaving is still the current one. */
export const userSkipped = new Set<() => void>();

export async function next(): Promise<void> {
  userSkipped.forEach((fn) => fn());
  cancelNetRecovery();
  pendingSeek = null;
  restoredStart = null;
  noteUserChange();
  holdPlaying();
  await quickFadeOut(140);
  if (isLocalMode()) return localAdvance(true);
  await playback().skipToNextItem();
}

export async function previous(): Promise<void> {
  cancelNetRecovery();
  restoredStart = null;
  noteUserChange();
  holdPlaying();
  if (isLocalMode()) {
    const el = localElement();
    await quickFadeOut(140);
    if (el.currentTime > 3 || localPos <= 0) {
      el.currentTime = 0;
      endHold();
      quickFadeBack();
    } else await loadLocalAt(localPos - 1);
    return;
  }
  const m = playback();
  await quickFadeOut(140);
  // Like every music app: restart the song unless we're near its beginning.
  if (m.currentPlaybackTime > 3) {
    await m.seekToTime(0);
    endHold();
    quickFadeBack();
  } else await m.skipToPreviousItem();
}

export const seek = async (seconds: number) => {
  if (isLocalMode()) {
    localElement().currentTime = seconds;
    return;
  }
  const m = playback();
  // A restored (paused, not yet started) song: remember the spot for when it starts.
  if (pendingSeek && !m.isPlaying) {
    pendingSeek = { ...pendingSeek, time: seconds };
    timeStore.set({ time: seconds });
    return;
  }
  pendingSeek = null;
  // One seek at a time: clicking lyric lines quickly used to stack seeks up
  // (slow, and sometimes the player froze). Only the latest target matters.
  seekTarget = seconds;
  if (seeking) return seeking;
  seeking = (async () => {
    try {
      while (seekTarget !== null) {
        const t = seekTarget;
        seekTarget = null;
        try {
          // MusicKit's seek can hang if another one lands mid-buffering; don't
          // let one stuck seek block every later one (that was the "freeze").
          const result = await Promise.race([
            m.seekToTime(t).then(() => "ok" as const),
            new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 3500)),
          ]);
          if (result === "timeout") {
            log(`seek to ${t.toFixed(1)}s took too long; retrying once`);
            if (seekTarget === null) {
              await Promise.race([m.seekToTime(t).catch(() => {}), new Promise((r) => setTimeout(r, 3500))]);
            }
          }
        } catch (err) {
          log("seek failed", err);
        }
      }
    } finally {
      seeking = null;
    }
  })();
  return seeking;
};
let seekTarget: number | null = null;
let seeking: Promise<void> | null = null;
export const jumpTo = async (index: number) => {
  cancelNetRecovery();
  pendingSeek = null;
  restoredStart = null;
  noteUserChange();
  holdPlaying();
  if (isLocalMode()) return loadLocalAt(index);
  await playback().changeToMediaAtIndex(index);
};

// ---------------------------------------------------------------------------
// Queue editing
// ---------------------------------------------------------------------------

/** A queue item as an API-style resource (for the track menu). */
export function queueItemResource(index: number): Resource | undefined {
  if (isLocalMode()) return localQueue[index];
  const item = playback().queue?.items?.[index];
  if (!item) return undefined;
  const lib = item.id.startsWith("i.");
  return {
    id: item.id,
    type: item.type ?? (lib ? "library-songs" : "songs"),
    ...(item.href ? { href: item.href } : null),
    attributes: {
      name: item.title,
      artistName: item.artistName,
      albumName: item.albumName,
      ...item.attributes,
      playParams: item.attributes?.playParams ?? { id: item.id, kind: "song", isLibrary: lib },
    },
  };
}

let queueBatch = false;
type InternalQueue = {
  remove?: (index: number) => unknown;
  _queueItems?: unknown[];
  _reindex?: () => void;
};

/**
 * Removes upcoming queue items. MusicKit has no documented API for this, so
 * try (1) queue.remove, (2) its internal item list, and verify each; if both
 * fail, (3) rebuild the queue without them, keeping the current song playing.
 */
/** Removes queue items after the current song. `rebuild: false` = only in place (returns false if that wasn't possible). */
async function removeQueueIndices(indices: number[], opts: { rebuild?: boolean; keepContext?: boolean } = {}): Promise<boolean> {
  const m = playback();
  const pos = m.queue?.position ?? -1;
  const targets = [...new Set(indices)].filter((i) => i > pos && i < (m.queue?.length ?? 0)).sort((a, b) => b - a);
  if (!targets.length) return true;
  // Sets everywhere: clearing a 10,000-song Up Next must not be O(n²).
  const drop = new Set(targets);
  const before = (m.queue?.items ?? []).map((x) => x.id);
  const expected = before.filter((_, i) => !drop.has(i));
  // Keep the shuffle source list in sync so a later shuffle toggle doesn't bring them back.
  const removedIds = new Set<string>();
  for (const i of targets) {
    const it = m.queue.items[i];
    if (it) removedIds.add(it.id);
  }
  if (currentContext && !opts.keepContext) {
    currentContext = currentContext.filter((t) => {
      const pp = t.attributes?.playParams;
      return !(removedIds.has(t.id) || (pp?.id && removedIds.has(pp.id)) || (pp?.catalogId && removedIds.has(pp.catalogId)));
    });
  }
  if (engineDriving && engine) {
    engine.removeAt(targets);
    return true;
  }
  const ok = () => {
    const now = (m.queue?.items ?? []).map((x) => x.id);
    return now.length === expected.length && now.every((id, i) => id === expected[i]);
  };
  const q = m.queue as unknown as InternalQueue;

  queueBatch = true; // one queue sync at the end, not one per removed song
  try {
    // Many songs: edit MusicKit's item list in one go.
    if (targets.length > 1 && Array.isArray(q._queueItems) && q._queueItems.length === before.length) {
      try {
        const kept = q._queueItems.filter((_, i) => !drop.has(i));
        q._queueItems.length = 0;
        for (const x of kept) q._queueItems.push(x);
        q._reindex?.();
        if (ok()) {
          syncQueue(m);
          return true;
        }
      } catch (err) {
        log("internal queue edit failed", err);
      }
    }
    try {
      if (typeof q.remove === "function" && (m.queue?.items?.length ?? 0) === before.length) {
        for (const i of targets) q.remove(i);
        if (ok()) {
          syncQueue(m);
          return true;
        }
      }
    } catch (err) {
      log("queue.remove failed", err);
    }
    try {
      if (Array.isArray(q._queueItems) && q._queueItems.length === before.length) {
        for (const i of targets) q._queueItems.splice(i, 1);
        q._reindex?.();
        if (ok()) {
          syncQueue(m);
          return true;
        }
      }
    } catch (err) {
      log("internal queue edit failed", err);
    }
  } finally {
    queueBatch = false;
  }

  if (opts.rebuild === false) return false;
  // Rebuild: same items minus the removed ones, resume the current song.
  log("rebuilding queue to remove items");
  await rebuildQueue(before.map((_, i) => i).filter((i) => !drop.has(i)));
  return true;
}

/** Reloads the queue as these current indexes, in this order, resuming the current song where it was. */
async function rebuildQueue(order: number[]): Promise<void> {
  const m = playback();
  const pos = m.queue?.position ?? -1;
  const list = order.map((i) => queueItemResource(i)).filter((r): r is Resource => !!r);
  const time = m.currentPlaybackTime;
  const wasPlaying = m.isPlaying;
  if (await loadQueue(list, Math.max(0, pos))) {
    const by = playback(); // (loading may have moved it to the engine)
    if (time > 1) await by.seekToTime(time);
    if (!wasPlaying) await by.pause();
  }
  syncQueue(playback());
}

/**
 * Moves an Up Next song (drag in the queue panel). `to` is the gap it's
 * dropped in, as a queue index before the move; `id` is the song that was
 * picked up, so a queue that changed mid-drag is left alone.
 */
export async function moveInQueue(from: number, to: number, id: string): Promise<void> {
  const m = isLocalMode() ? null : playback();
  const items: { id: string }[] = m ? (m.queue?.items ?? []) : localQueue;
  const pos = m ? (m.queue?.position ?? -1) : localPos;
  // The current song may have moved on during the drag: never drop at or above it.
  const gap = Math.min(items.length, Math.max(pos + 1, to));
  if (from <= pos || items[from]?.id !== id || gap === from || gap === from + 1) return;
  if (!m) {
    localQueue = moveItem(localQueue, from, gap);
    return syncLocalQueue();
  }
  if (engineDriving && engine) return engine.move(from, gap);
  // In place first (MusicKit's own item list), so playback isn't touched.
  const before = items.map((x) => x.id);
  const expected = moveItem(before, from, gap);
  const q = m.queue as unknown as InternalQueue;
  const setItems = (list: unknown[]) => {
    q._queueItems!.length = 0;
    for (const x of list) q._queueItems!.push(x);
    q._reindex?.();
  };
  queueBatch = true;
  try {
    if (Array.isArray(q._queueItems) && q._queueItems.length === before.length) {
      const original = [...q._queueItems];
      setItems(moveItem(original, from, gap));
      const now = m.queue?.items ?? [];
      if (now.length === expected.length && now.every((x, i) => x.id === expected[i])) return syncQueue(m);
      setItems(original);
    }
  } catch (err) {
    log("internal queue move failed", err);
  } finally {
    queueBatch = false;
  }
  log("rebuilding queue to move a song");
  await rebuildQueue(moveItem(before.map((_, i) => i), from, gap));
}

export async function removeFromQueue(index: number): Promise<void> {
  if (isLocalMode()) {
    if (index <= localPos || index >= localQueue.length) return;
    localQueue = localQueue.filter((_, i) => i !== index);
    return syncLocalQueue();
  }
  await removeQueueIndices([index]);
}

/** Clears everything after the current song. */
export async function clearUpNext(): Promise<void> {
  if (isLocalMode()) {
    localQueue = localQueue.slice(0, localPos + 1);
    syncLocalQueue();
    return notify("Up Next cleared", 2000);
  }
  const m = playback();
  const pos = m.queue?.position ?? -1;
  const len = m.queue?.length ?? 0;
  const indices = Array.from({ length: Math.max(0, len - pos - 1) }, (_, k) => pos + 1 + k);
  await removeQueueIndices(indices);
  currentContext = null;
  notify("Up Next cleared", 2000);
}

export function setVolume(volume: number): void {
  const v = Math.min(1, Math.max(0, volume));
  applyVolume(v); // through the volume curve / audio engine
  playerStore.set({ volume: v });
  saveSetting("volume", v);
}

export function cycleRepeat(): void {
  const m = playback();
  const order = [RepeatMode.none, RepeatMode.all, RepeatMode.one];
  const nextMode = order[(order.indexOf(playerStore.get().repeat as 0 | 1 | 2) + 1) % order.length];
  try {
    m.repeatMode = nextMode;
  } catch {
    /* ignore */
  }
  playerStore.set({ repeat: nextMode });
}

function setShuffleFlag(on: boolean): void {
  playerStore.set({ shuffle: on });
  saveSetting("shuffle", on);
}

/** Toggle shuffle mid-playback. Only Up Next changes; the current song keeps playing. */
export async function toggleShuffle(): Promise<void> {
  const m = playback();
  const on = !playerStore.get().shuffle;
  setShuffleFlag(on);
  if (isLocalMode()) {
    const cur = localQueue[localPos];
    if (!cur) return;
    const rest = (on ? shuffleKeepFirst(localOriginal, cur) : localOriginal).filter((t) => t !== cur);
    const idx = on ? 0 : localOriginal.indexOf(cur);
    localQueue = on ? [cur, ...rest] : localOriginal;
    localPos = Math.max(0, idx);
    return syncLocalQueue();
  }
  const current = m.nowPlayingItem;
  const pos = m.queue?.position ?? -1;
  if (!current || pos < 0) return;

  // Shuffle only changes what comes NEXT: the current song keeps playing,
  // untouched. Up Next is replaced with:
  //   on  -> every other song of the list, shuffled
  //   off -> the rest of the list in its original order (like Apple Music)
  // Songs you added with Play Next / Play Later stay at the front.
  const items = m.queue?.items ?? [];
  const context = currentContext ?? items.map((_, i) => queueItemResource(i)).filter((r): r is Resource => !!r);
  const plan = planUpNext(context, current, items.slice(pos + 1), on);
  const idx = plan.index;
  const extras = plan.extras.map((k) => queueItemResource(pos + 1 + k)).filter((r): r is Resource => !!r);
  const next = [...extras, ...plan.next];

  const upcomingIdx = Array.from({ length: Math.max(0, items.length - pos - 1) }, (_, k) => pos + 1 + k);
  // (keepContext: the list we shuffle from must keep every song.)
  const cleared = await removeQueueIndices(upcomingIdx, { rebuild: false, keepContext: true });
  if (cleared) {
    try {
      if (next.length) await m.playLater({ items: next });
      syncQueue(m);
      notify(on ? "Shuffle on" : "Shuffle off: playing in order from here", 1800);
      return;
    } catch (err) {
      log("shuffle: couldn't append the new Up Next, rebuilding", err);
    }
  }

  // Fallback: rebuild the whole queue, starting on the current song where it was.
  const cur = idx >= 0 ? context[idx] : queueItemResource(pos);
  if (!cur) return;
  const time = m.currentPlaybackTime;
  const wasPlaying = m.isPlaying;
  if (await loadQueue([cur, ...next], 0)) {
    const by = playback();
    if (time > 1) await by.seekToTime(time);
    if (!wasPlaying) await by.pause();
  }
}


// ---------------------------------------------------------------------------
// Local files: Orchard's own player (files play in their original quality,
// through the same audio engine). MusicKit is paused while it's active.
// ---------------------------------------------------------------------------

let localEl: HTMLAudioElement | null = null;
let localQueue: Resource[] = [];
let localOriginal: Resource[] = [];
let localPos = -1;

export const isLocalMode = () => playerStore.get().mode === "local";

const localTransport: Transport = {
  time: () => {
    const el = localEl;
    return el && el.duration ? { time: el.currentTime, duration: el.duration } : null;
  },
  isPlaying: () => !!localEl && !localEl.paused,
  hasNext: () => localPos < localQueue.length - 1,
  skip: () => void localAdvance(true),
  element: () => localEl,
  // True crossfade: a second <audio> plays this file's ending.
  crossfadeSource: () => (localEl?.src ? { kind: "file", url: localEl.src } : null),
};

// If the audio engine can't hear local files on this PC (it only gets
// silence), they play straight to the speakers instead (no EQ for them).
const LOCAL_DIRECT = "local.directAudio";
let localDirect = loadSetting<boolean>(LOCAL_DIRECT, false);

function localElement(): HTMLAudioElement {
  if (localEl) return localEl;
  const el = new Audio();
  el.preload = "auto";
  if (localDirect) el.dataset.orchardDirect = "1"; // not routed through the engine
  else el.crossOrigin = "anonymous"; // lets the audio engine (Web Audio) process it
  el.addEventListener("timeupdate", () => {
    if (isLocalMode()) timeStore.set({ time: el.currentTime, duration: el.duration || 0 });
  });
  el.addEventListener("durationchange", () => isLocalMode() && timeStore.set({ duration: el.duration || 0 }));
  el.addEventListener("playing", () => {
    if (!isLocalMode()) return;
    playingReached();
    playerStore.set({ isPlaying: true, playbackState: PlaybackState.playing });
    ensureAudible();
    if (!localDirect) checkLocalAudible(el);
  });
  el.addEventListener("pause", () => {
    if (!isLocalMode()) return;
    // A song ending fires "pause" just before "ended": the next one is coming.
    if (el.ended && (localPos < localQueue.length - 1 || playerStore.get().repeat !== RepeatMode.none) && !sleepEndOfSong) holdPlaying();
    notPlayingDuringHold();
    if (!holding()) playerStore.set({ isPlaying: false, playbackState: PlaybackState.paused });
  });
  el.addEventListener("waiting", () => {
    if (!isLocalMode()) return;
    notPlayingDuringHold();
    playerStore.set({ playbackState: PlaybackState.waiting });
  });
  el.addEventListener("ended", () => void localAdvance(false));
  el.addEventListener("error", () => {
    if (!isLocalMode()) return;
    notify(`Couldn't play “${localQueue[localPos]?.attributes?.name ?? "this file"}”. Skipping.`);
    if (localPos < localQueue.length - 1) setTimeout(() => void localAdvance(true), 400);
  });
  localEl = el;
  return el;
}

/** A couple of seconds into a local song: is the engine actually getting sound? */
let localCheck: ReturnType<typeof setTimeout> | undefined;
function checkLocalAudible(el: HTMLAudioElement): void {
  clearTimeout(localCheck);
  const startedAt = el.currentTime;
  localCheck = setTimeout(async () => {
    if (localEl !== el || !isLocalMode() || el.paused || el.muted || localDirect) return;
    if (!engineRoutes(el) || el.currentTime < startedAt + 1.5) return; // not routed / not advancing
    // Pure digital zeros for ~2.5 s of a playing file (a quiet intro still isn't exactly 0).
    for (let i = 0; i < 5; i++) {
      if (enginePeak() !== 0 || localEl !== el || el.paused) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    // Silence in, silence out: Chromium hands Web Audio zeros for this file.
    console.warn("[orchard] local file is silent through the audio engine; switching local files to direct playback", {
      src: el.currentSrc,
      readyState: el.readyState,
      networkState: el.networkState,
      time: el.currentTime,
    });
    localDirect = true;
    saveSetting(LOCAL_DIRECT, true);
    const src = el.src;
    const time = el.currentTime;
    el.pause();
    localEl = null;
    const fresh = localElement();
    setTransport(localTransport, fresh);
    fresh.src = src;
    fresh.addEventListener("loadedmetadata", () => (fresh.currentTime = time), { once: true });
    void fresh.play().catch((err) => log("direct local play failed", err));
    el.removeAttribute("src");
    el.load();
    notify("Local files now play directly (the audio engine got no sound from them), so EQ doesn't apply to them.", 7000);
  }, 2600);
}

function localNowPlaying(t: Resource): NowPlaying {
  const a = t.attributes ?? {};
  return {
    id: t.id,
    title: a.name ?? "Unknown",
    artist: a.artistName ?? "",
    album: a.albumName ?? "",
    artwork: t.href ? localArtUrl(t.href, 600) : undefined,
    explicit: false,
  };
}

function syncLocalQueue(): void {
  playerStore.set({
    queue: localQueue.map((t) => {
      const np = localNowPlaying(t);
      return { id: t.id, title: np.title, artist: np.artist, album: np.album, artwork: np.artwork, duration: t.attributes?.durationInMillis ?? 0, explicit: false };
    }),
    position: localPos,
  });
}

async function playLocal(tracks: Resource[], startIndex: number, shuffleOpt?: boolean): Promise<void> {
  const list = tracks.filter((t) => t.attributes?.playParams && t.href);
  if (!list.length) return notify("These files can't be played here (ALAC/AIFF). Import them to Apple Music instead.");
  const start = Math.max(0, list.indexOf(tracks[startIndex]));
  const shuffle = shuffleOpt ?? playerStore.get().shuffle;
  if (shuffleOpt !== undefined) setShuffleFlag(shuffleOpt);
  try {
    await playback().pause(); // also when its song is still loading
  } catch {
    /* MusicKit not ready */
  }
  const el = localElement();
  playerStore.set({ mode: "local" });
  setEngineDriven(false);
  setTransport(localTransport, el);
  localOriginal = list;
  localQueue = shuffle ? shuffleKeepFirst(list, list[start]) : list;
  await loadLocalAt(shuffle ? 0 : start);
}

async function loadLocalAt(index: number): Promise<void> {
  const t = localQueue[index];
  if (!t?.href) return;
  const el = localElement();
  localPos = index;
  const np = localNowPlaying(t);
  playerStore.set({ nowPlaying: np, position: index });
  syncLocalQueue();
  syncMediaSession(np);
  onTrackChange(t.id);
  timeStore.set({ time: 0, duration: (t.attributes?.durationInMillis ?? 0) / 1000 });
  el.src = localFileUrl(t.href);
  try {
    await el.play();
  } catch (err) {
    log("local play failed", err);
  }
}

async function localAdvance(manual: boolean): Promise<void> {
  const repeat = playerStore.get().repeat;
  if (!manual && sleepEndOfSong) {
    sleepEndOfSong = false;
    sleepStore.set({ until: null, endOfSong: false });
    playerStore.set({ isPlaying: false, playbackState: PlaybackState.paused });
    return notify("Sleep timer: paused after the song", 4000);
  }
  if (!manual && repeat === RepeatMode.one) {
    const el = localElement();
    el.currentTime = 0;
    await el.play().catch(() => {});
    return;
  }
  if (localPos < localQueue.length - 1) {
    holdPlaying();
    return loadLocalAt(localPos + 1);
  }
  if (repeat === RepeatMode.all && localQueue.length) return loadLocalAt(0);
  playerStore.set({ isPlaying: false, playbackState: PlaybackState.ended });
}

/** Add local songs to the local queue (returns false if this isn't a local-queue situation). */
function localQueueAdd(tracks: Resource[], method: "playNext" | "playLater"): boolean {
  const local = tracks.filter((t) => t.type === "local-songs" && t.attributes?.playParams);
  if (!local.length) return false;
  if (filesOnEngine() && !isLocalMode()) {
    if (playerStore.get().context !== "station") return false; // they queue like any other song
    notify("Local files can't join a station.");
    return true;
  }
  if (!isLocalMode() || !localQueue.length) {
    if (local.length === tracks.length) {
      void playLocal(local, 0, false);
      return true;
    }
    notify("Local files and Apple Music songs can't share a queue yet.");
    return true;
  }
  if (local.length !== tracks.length) notify("Only the local files were added (Apple Music songs can't join a local queue yet).");
  localQueue = method === "playNext" ? [...localQueue.slice(0, localPos + 1), ...local, ...localQueue.slice(localPos + 1)] : [...localQueue, ...local];
  localOriginal = [...localOriginal, ...local];
  syncLocalQueue();
  notify(method === "playNext" ? `Playing next: ${local.length === 1 ? local[0].attributes?.name : `${local.length} songs`}` : `Added ${local.length === 1 ? "1 song" : `${local.length} songs`} to the queue`, 2500);
  return true;
}

/** Web Audio gets no sound from local files on this PC: play them the direct way from now on. */
function playFilesDirectly(): void {
  if (localDirect || !engine) return;
  const m = playback();
  const current = queueItemResource(m.queue?.position ?? -1);
  const time = m.currentPlaybackTime;
  console.warn("[orchard] local files are silent through the audio engine; playing them directly from now on");
  localDirect = true;
  saveSetting(LOCAL_DIRECT, true);
  notify("Local files now play directly (the audio engine got no sound from them), so EQ doesn't apply to them.", 7000);
  if (current?.type !== "local-songs") return;
  const files = (m.queue?.items ?? []).map((_, i) => queueItemResource(i)).filter((t): t is Resource => t?.type === "local-songs");
  const at = files.findIndex((t) => t.id === current.id);
  void playLocal(files, at, false).then(() => (localElement().currentTime = time));
}

/** Leave local mode (Apple Music playback is starting). */
function stopLocal(): void {
  if (!isLocalMode()) return;
  localEl?.pause();
  playerStore.set({ mode: "apple" });
  setTransport(null);
  setEngineDriven(onEngine());
}

/** For the lyrics clock: what's the playback time right now? */
export function clockSample(): { reported: number; playing: boolean; precise?: number } {
  if (isLocalMode() && localEl) return { reported: localEl.currentTime, playing: !localEl.paused, precise: localEl.currentTime };
  const m = playback();
  // (The engine's time is exact; MusicKit's is in whole seconds.)
  return { reported: m.currentPlaybackTime, playing: m.isPlaying, precise: onEngine() ? m.currentPlaybackTime : undefined };
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

export async function signIn(): Promise<void> {
  try {
    await mk().authorize();
  } catch (err) {
    const detail = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err);
    notify(`Sign-in failed: ${detail || "unknown error"}`, 10_000);
    log("authorize failed", err);
  }
  playerStore.set({ authorized: mk().isAuthorized });
}

export async function signOut(): Promise<void> {
  await engine?.stop();
  await mk().unauthorize();
  playerStore.set({ authorized: false });
  await forgetStats().catch(() => {});
}

// ---------------------------------------------------------------------------
// Sync MusicKit -> store, plus recovery watchdogs
// ---------------------------------------------------------------------------

function toNowPlaying(item: MKMediaItem | null | undefined): NowPlaying | null {
  if (!item) return null;
  const a = item.attributes ?? {};
  return {
    id: item.id,
    title: item.title ?? a.name ?? "Unknown",
    artist: item.artistName ?? a.artistName ?? "",
    album: item.albumName ?? a.albumName ?? "",
    artwork: item.href ? localArtUrl(item.href, 600) : (a.artwork?.url ?? item.artwork?.url ?? item.artworkURL),
    albumId: item.container?.type?.includes("album") ? item.container.id : undefined,
    explicit: a.contentRating === "explicit",
    bgColor: a.artwork?.bgColor ?? item.artwork?.bgColor,
  };
}

/** MusicKit sometimes hands over a queued item before its artwork is filled
 *  in; the list we queued from has it, so borrow it from there. */
function withContextArtwork(np: NowPlaying | null, item: MKMediaItem | null | undefined): NowPlaying | null {
  if (!np || np.artwork || !item || !currentContext) return np;
  const src = currentContext.find((t) => matchesItem(t, item));
  const art = src?.attributes?.artwork;
  return art?.url ? { ...np, artwork: art.url, bgColor: np.bgColor ?? art.bgColor } : np;
}

/** Artwork from the list we queued from, by any of a song's ids (built once per list). */
let artIndexOf: Resource[] | null = null;
const artIndex = new Map<string, string>();
function contextArtwork(item: MKMediaItem): string | undefined {
  if (!currentContext) return undefined;
  if (artIndexOf !== currentContext) {
    artIndex.clear();
    for (const t of currentContext) {
      const url = t.attributes?.artwork?.url;
      if (!url) continue;
      const pp = t.attributes?.playParams;
      for (const k of [t.id, pp?.id, pp?.catalogId]) if (k) artIndex.set(k, url);
    }
    artIndexOf = currentContext;
  }
  return artIndex.get(item.id);
}

/** A saved song (Resource) shown as "now playing" before MusicKit has loaded it. */
function resourceNowPlaying(r: Resource): NowPlaying {
  const a = r.attributes ?? {};
  return {
    id: r.id,
    title: a.name ?? "Unknown",
    artist: a.artistName ?? "",
    album: a.albumName ?? "",
    artwork: a.artwork?.url,
    explicit: a.contentRating === "explicit",
  };
}

function toQueueEntry(item: MKMediaItem): QueueEntry {
  const np = toNowPlaying(item)!;
  if (!np.artwork) np.artwork = contextArtwork(item);
  const a = item.attributes ?? {};
  return {
    id: np.id,
    title: np.title,
    artist: np.artist,
    album: np.album,
    artwork: np.artwork,
    duration: item.playbackDuration ?? a.durationInMillis ?? 0,
    explicit: a.contentRating === "explicit",
  };
}

// Same MusicKit item -> same entry object, so unchanged queue rows don't re-render.
const entryCache = new WeakMap<object, QueueEntry>();
function cachedEntry(item: MKMediaItem): QueueEntry {
  let e = entryCache.get(item);
  if (!e) {
    e = toQueueEntry(item);
    entryCache.set(item, e);
  }
  return e;
}

function syncQueue(m: MusicKitInstance): void {
  const items = m.queue?.items ?? [];
  playerStore.set({ queue: items.map(cachedEntry), position: m.queue?.position ?? -1 });
  scheduleSessionSave();
}

function syncMediaSession(np: NowPlaying | null): void {
  if (!("mediaSession" in navigator) || !np) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: np.title,
      artist: np.artist,
      album: np.album,
      artwork: np.artwork ? [{ src: artworkUrl(np.artwork, 512)!, sizes: "512x512" }] : [],
    });
  } catch {
    /* ignore */
  }
}

function installMediaKeys(): void {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const safe = (fn: () => unknown) => () => void Promise.resolve(fn()).catch(() => {});
  try {
    ms.setActionHandler("play", safe(() => (isLocalMode() ? localElement().play() : restoredStart ? togglePlay() : playback().play())));
    ms.setActionHandler("pause", safe(() => (endHold(), isLocalMode() ? localElement().pause() : playback().pause())));
    ms.setActionHandler("nexttrack", safe(next));
    ms.setActionHandler("previoustrack", safe(previous));
    ms.setActionHandler("seekto", (d) => {
      if (d.seekTime != null) void seek(d.seekTime);
    });
  } catch {
    /* some actions unsupported */
  }
}

/** The current song as an API-style resource (for menus, links, rating). */
export function nowPlayingResource(): Resource | undefined {
  if (isLocalMode()) return localQueue[localPos];
  const m = playback();
  const pos = m.queue?.position ?? -1;
  return pos >= 0 ? queueItemResource(pos) : undefined;
}

export function initPlayer(m: MusicKitInstance): void {
  applyVolume(playerStore.get().volume);
  setContext(playerStore.get().context);

  playerStore.set({
    ready: true,
    authorized: m.isAuthorized,
    repeat: m.repeatMode ?? 0,
    playbackState: m.playbackState,
    isPlaying: m.isPlaying,
    nowPlaying: toNowPlaying(m.nowPlayingItem),
  });
  syncQueue(m);
  installMediaKeys();
  m.addEventListener("authorizationStatusDidChange", () => playerStore.set({ authorized: m.isAuthorized }));
  listenTo(m);
}

/** Follow a player's events (only while it's the one playing). */
function listenTo(m: MusicKitInstance): void {
  let consecutiveErrors = 0;
  let advanceTimer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const elsewhere = () => isLocalMode() || playback() !== m;

  const queueRemaining = () => (m.queue?.position ?? 0) < (m.queue?.length ?? 0) - 1;

  m.addEventListener("playbackStateDidChange", () => {
    if (elsewhere()) return;
    const state = m.playbackState;
    if (state === PlaybackState.playing) playingReached();
    else {
      notPlayingDuringHold();
      if (state === PlaybackState.ended && queueRemaining()) holdPlaying();
    }
    playerStore.set({ playbackState: state, isPlaying: m.isPlaying || holding() });

    clearTimeout(advanceTimer);
    clearTimeout(stallTimer);
    if (state === PlaybackState.paused && !holding()) scheduleSessionSave();
    // "End of current song": the engine paused at the end of the song.
    if (state === PlaybackState.paused && sleepEndOfSong && onEngine() && engine?.debug().finished) sleepAfterSong(m);

    if (state === PlaybackState.playing) {
      consecutiveErrors = 0;
      if (!onEngine()) ensureAudible();
      if (pendingSeek !== null) {
        const p = pendingSeek;
        pendingSeek = null;
        // Only resume the restored position on the restored song itself.
        const item = m.nowPlayingItem;
        if (p.time > 2 && item && (item.id === p.id || p.ids?.includes(item.id))) void m.seekToTime(p.time).catch(() => {});
      }
    }

    // Watchdog 1: a track ended but MusicKit didn't advance (a classic
    // "playlist stops after one song" bug in wrappers).
    if (state === PlaybackState.ended || state === PlaybackState.completed) {
      advanceTimer = setTimeout(() => {
        if (netRecovery || elsewhere()) return;
        const s = m.playbackState;
        const moving = s === PlaybackState.playing || s === PlaybackState.loading || s === PlaybackState.seeking;
        if (moving) return;
        if (queueRemaining()) {
          log("watchdog: auto-advance missed, skipping to next");
          void m.skipToNextItem().catch(() => {});
        } else if (m.repeatMode === RepeatMode.all && (m.queue?.length ?? 0) > 0) {
          log("watchdog: repeat-all restart");
          void m.changeToMediaAtIndex(0).then(() => m.play()).catch(() => {});
        } else if (playbackPrefs().autoplay && playerStore.get().context !== "station") {
          void autoplaySimilar();
        }
      }, 1500);
    }

    // Watchdog 2: stuck buffering. Nudge once, then skip.
    if (state === PlaybackState.waiting || state === PlaybackState.stalled) {
      stallTimer = setTimeout(() => {
        if (netRecovery || elsewhere()) return;
        if (m.playbackState !== PlaybackState.waiting && m.playbackState !== PlaybackState.stalled) return;
        log("watchdog: stalled, nudging playback");
        void m.seekToTime(m.currentPlaybackTime).catch(() => {});
        stallTimer = setTimeout(() => {
          if (netRecovery || elsewhere()) return;
          if (m.playbackState === PlaybackState.waiting || m.playbackState === PlaybackState.stalled) {
            log("watchdog: still stalled, skipping");
            if (queueRemaining()) void m.skipToNextItem().catch(() => {});
          }
        }, 15_000);
      }, 12_000);
    }
  });

  m.addEventListener("nowPlayingItemDidChange", () => {
    if (elsewhere()) return;
    const np = withContextArtwork(toNowPlaying(m.nowPlayingItem), m.nowPlayingItem);
    if (pendingSeek && m.nowPlayingItem && !pendingFor(m.nowPlayingItem)) pendingSeek = null;
    playerStore.set({ nowPlaying: np, position: m.queue?.position ?? -1 });
    syncMediaSession(np);
    if (np && !np.artwork) {
      // Artwork may fill in a moment later.
      setTimeout(() => {
        const later = withContextArtwork(toNowPlaying(m.nowPlayingItem), m.nowPlayingItem);
        if (later?.artwork && later.id === playerStore.get().nowPlaying?.id) {
          playerStore.set({ nowPlaying: later });
          syncMediaSession(later);
        }
      }, 1500);
    }
    if (onEngine()) noteChange();
    else onTrackChange(np?.id ?? null);
    scheduleSessionSave();
    if (sleepEndOfSong && np && !userChangedRecently()) {
      // "End of current song" sleep timer: the song ended before the time
      // check below caught it (e.g. an early hand-over). Skipping yourself
      // doesn't count as the song ending.
      sleepAfterSong(m);
    }
  });

  m.addEventListener("queueItemsDidChange", () => {
    if (elsewhere() || queueBatch) return;
    syncQueue(m); // (schedules the session save)
  });
  m.addEventListener("queuePositionDidChange", () => !elsewhere() && playerStore.set({ position: m.queue?.position ?? -1 }));

  m.addEventListener("playbackTimeDidChange", () => {
    if (elsewhere()) return;
    // Restored song not started yet: keep showing where you left off.
    if (pendingSeek && !m.isPlaying && (!m.nowPlayingItem || pendingFor(m.nowPlayingItem))) {
      timeStore.set({ time: pendingSeek.time, duration: m.currentPlaybackDuration || timeStore.get().duration });
      return;
    }
    timeStore.set({ time: m.currentPlaybackTime, duration: m.currentPlaybackDuration });
    if (!onEngine()) onTime(m.currentPlaybackTime, m.currentPlaybackDuration);
    // "End of current song": pause in the last moment of this song, so the next one never starts.
    if (sleepEndOfSong && m.isPlaying && !onEngine()) { // (the engine stops at the end by itself: holdAtEnd)
      const pt = applePlaybackTime();
      const left = pt ? pt.duration - pt.time : Infinity;
      // Whole-second time (no media element to read): stop in the last second instead.
      if (pt && pt.duration > 1 && (left < 0.6 || (Number.isInteger(pt.time) && left <= 1))) sleepAfterSong(m);
    }
  });
  let previewWarned = false;
  m.addEventListener("playbackDurationDidChange", () => {
    if (elsewhere()) return;
    const duration = m.currentPlaybackDuration;
    timeStore.set({ duration });
    // Full song is longer than ~31s but we're only getting a 30s stream:
    // the Widevine license was refused (usually missing VMP signing).
    const fullMs = m.nowPlayingItem?.playbackDuration ?? m.nowPlayingItem?.attributes?.durationInMillis ?? 0;
    if (!previewWarned && duration > 25 && duration < 31.5 && fullMs > 40_000) {
      previewWarned = true;
      notify("Only 30-second previews are playing. Run `npm run vmp:dev` (see README → DRM setup), then restart.", 12_000);
    }
  });

  m.addEventListener("repeatModeDidChange", () => !elsewhere() && playerStore.set({ repeat: m.repeatMode }));

  // Recovery: skip tracks that fail to play instead of halting the playlist,
  // unless the problem is the connection: then every song would fail, so wait
  // for the network to come back and resume the same song where it stopped.
  const onError = (event: unknown) => {
    if (elsewhere()) return;
    log("playback error", safeText(event));
    // (The engine gives up on a song that hangs for 15 s: one more try is enough then.)
    const tooSlow = (event as { name?: string } | null)?.name === "LoadTimeout";
    // A "network" error right after we resumed this same song twice is
    // really the song: skip it like any other failure.
    const id = m.nowPlayingItem?.id ?? null;
    const repeatFail = !!lastResume && lastResume.id === id && Date.now() - lastResume.at < 30_000 && lastResume.count >= (tooSlow ? 1 : 2);
    const file = m.nowPlayingItem?.type === "local-songs"; // (the connection has nothing to do with it)
    if (isNetworkError(event) && !repeatFail && !file) {
      void recoverFromNetworkError(m);
      return;
    }
    if (netRecovery) return; // fallout from the outage, not the song
    consecutiveErrors++;
    const title = playerStore.get().nowPlaying?.title ?? "track";
    if (consecutiveErrors > 5) {
      notify("Several tracks in a row failed to play. Playback stopped - check your connection or DRM setup.", 8000);
      return;
    }
    notify(`Skipped "${title}" - it couldn't be played.`);
    const bad = m.nowPlayingItem;
    if (queueRemaining()) {
      setTimeout(() => {
        // Not if you've started something else meanwhile.
        if (!elsewhere() && m.nowPlayingItem === bad) void m.skipToNextItem().catch(() => {});
      }, 400);
    }
  };
  m.addEventListener("mediaPlaybackError", onError);
}

// ---------------------------------------------------------------------------
// Connection drops: pause the skipping, wait, resume the same song
// ---------------------------------------------------------------------------

/** MusicKit network failures: "NETWORK_ERROR; Could not fetch manifest", "loadSegmentError", fetch failures. */
export function isNetworkError(event: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if ((event as { name?: string } | null)?.name === "LoadTimeout") return true;
  let text = "";
  try {
    const e = event as { errorCode?: string; name?: string; message?: string; description?: string; reason?: string };
    text = [e?.errorCode, e?.name, e?.message, e?.description, e?.reason, String(event)].filter(Boolean).join(" ");
  } catch {
    /* ignore */
  }
  return /NETWORK_ERROR|loadSegmentError|fetch manifest|Failed to fetch|ERR_(CONNECTION|NETWORK|INTERNET|NAME_NOT_RESOLVED|TIMED_OUT)|timed?\s*out|offline/i.test(text);
}

/** Can we reach Apple's audio servers? (no-cors: any answer at all means yes) */
async function appleReachable(): Promise<boolean> {
  const devHook = (window as unknown as { __orchardReachable?: () => Promise<boolean> }).__orchardReachable; // dev harness only
  if (devHook) return devHook();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    await fetch(`https://aod-ssl.itunes.apple.com/?orchard-ping=${Date.now()}`, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

type NetRecovery = { id: string | null; pos: number; time: number; since: number };
let lastResume: { id: string | null; at: number; count: number } | null = null;
function noteResume(id: string | null): void {
  lastResume = { id, at: Date.now(), count: lastResume && lastResume.id === id && Date.now() - lastResume.at < 30_000 ? lastResume.count + 1 : 1 };
}
let netRecovery: NetRecovery | null = null;
export const connectionStore = createStore({ problem: false });

async function recoverFromNetworkError(m: MusicKitInstance): Promise<void> {
  if (netRecovery) return; // already waiting
  const pos = m.queue?.position ?? -1;
  netRecovery = { id: m.nowPlayingItem?.id ?? null, pos, time: m.currentPlaybackTime || timeStore.get().time || 0, since: Date.now() };
  connectionStore.set({ problem: true });
  endHold();
  playerStore.set({ isPlaying: false });
  notify("Lost the connection to Apple Music. Orchard will pick the song back up when it's back.", 8000);
  try {
    await m.pause();
  } catch {
    /* ignore */
  }
  let delay = 3000;
  for (;;) {
    const r: NetRecovery | null = netRecovery;
    if (!r) return; // the user started something else
    if (Date.now() - r.since > 15 * 60_000) {
      netRecovery = null;
      connectionStore.set({ problem: false });
      notify("Still can't reach Apple Music. Press play to try again.", 10_000);
      return;
    }
    await new Promise<void>((res) => {
      const done = () => {
        window.removeEventListener("online", done);
        res();
      };
      window.addEventListener("online", done);
      setTimeout(done, delay);
    });
    delay = Math.min(15_000, delay * 1.5);
    if (netRecovery !== r) return;
    if (!(await appleReachable())) continue;
    // Back: reload the same song and continue from where it stopped.
    netRecovery = null;
    connectionStore.set({ problem: false });
    noteResume(r.id);
    try {
      if (r.pos >= 0 && !onEngine()) await m.changeToMediaAtIndex(r.pos); // (the engine still has the song and the spot)
      if (r.time > 2 && !onEngine()) pendingSeek = { id: m.nowPlayingItem?.id ?? "", time: r.time };
      await m.play();
      notify("Connection's back. Resuming.", 2500);
    } catch (err) {
      log("resume after outage failed", err);
      notify("Connection's back. Press play to continue.", 5000);
    }
    return;
  }
}

/** Anything the user starts cancels a pending network resume. */
function cancelNetRecovery(): void {
  if (!netRecovery) return;
  netRecovery = null;
  connectionStore.set({ problem: false });
}

// ---------------------------------------------------------------------------
// Playback preferences: autoplay, resume where you left off
// ---------------------------------------------------------------------------

export type PlaybackPrefs = { autoplay: boolean; resume: boolean; notifications: boolean };
export const playbackPrefsStore = createStore<PlaybackPrefs>({ autoplay: true, resume: true, notifications: false, ...loadSetting<Partial<PlaybackPrefs>>("playbackPrefs", {}) });
const playbackPrefs = () => playbackPrefsStore.get();
export function setPlaybackPrefs(patch: Partial<PlaybackPrefs>): void {
  playbackPrefsStore.set(patch);
  saveSetting("playbackPrefs", playbackPrefsStore.get());
}

/** The queue ran out: keep the music going with a station based on the last song. */
async function autoplaySimilar(): Promise<void> {
  const last = nowPlayingResource();
  const id = last?.attributes?.playParams?.catalogId ?? (last && /^\d+$/.test(last.id) ? last.id : undefined);
  if (!id) return;
  try {
    notify("Autoplay: playing similar music", 3000);
    await playStation(`ra.${id}`);
  } catch (err) {
    log("autoplay failed", err);
  }
}

let pendingSeek: { id: string; time: number; ids?: string[] } | null = null;
/** Is this the song the restored position belongs to? (any of its ids) */
const pendingFor = (item: MKMediaItem | null | undefined) =>
  !!pendingSeek && !!item && (item.id === pendingSeek.id || !!pendingSeek.ids?.includes(item.id));
/** Restored but not started yet: which queue item to start on when you press play. */
let restoredStart: { index: number } | null = null;
/** The saved song is on screen while the engine is still starting. */
let restoring = false;
/** You pressed Play during that. */
let playAfterRestore = false;
let sessionTimer: ReturnType<typeof setTimeout> | undefined;
/** Don't overwrite the saved session before we've had the chance to restore it. */
let sessionReady = false;
const SESSION_KEY = "session.v1"; // old: everything in localStorage (could silently hit the size limit)
const QUEUE_KEY = "session.queue.v2"; // the queue itself, in IndexedDB (no size worries)
const POS_KEY = "session.pos.v2"; // tiny: which song and where, written often and on close

type SavedSession = { items: Resource[]; position: number; time: number; context: PlayContext; savedAt: number; playing?: boolean };
type SavedPos = { id: string | null; position: number; time: number; savedAt: number; playing: boolean };

function scheduleSessionSave(): void {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    sessionTimer = undefined;
    saveSession();
  }, 1500);
}

/** Where we are in the queue: cheap, so it's saved every few seconds and when Orchard closes. */
function savePosition(): void {
  if (!sessionReady || isLocalMode() || !playbackPrefs().resume) return;
  try {
    const m = playback();
    const pos = m.queue?.position ?? -1;
    if (pos < 0 || !m.nowPlayingItem) return;
    const time = pendingSeek && !m.isPlaying ? pendingSeek.time : m.currentPlaybackTime || 0;
    const rec: SavedPos = { id: m.nowPlayingItem.id ?? null, position: pos, time, savedAt: Date.now(), playing: m.isPlaying };
    saveSetting(POS_KEY, rec);
  } catch {
    /* ignore */
  }
}

/** What the last queue write covered, so an unchanged queue isn't rewritten. */
let savedWindow: SaveWindow | null = null;

/**
 * The queue (up to 12,000 songs around the current one) plus the position.
 * Writing 12k songs to IndexedDB is several MB, so it only happens when the
 * queue itself changed; a song change just updates the small position record.
 */
function saveSession(): void {
  if (!sessionReady || isLocalMode() || !playbackPrefs().resume) return;
  try {
    const m = playback();
    const len = m.queue?.length ?? 0;
    const pos = m.queue?.position ?? -1;
    if (!len || pos < 0) return;
    const queueItems = m.queue?.items ?? [];
    const { from, to } = chooseWindow(savedWindow, pos, len);
    const ids: string[] = [];
    for (let i = from; i < to; i++) ids.push(queueItems[i]?.id ?? "");
    if (sameWindow(savedWindow, from, ids)) {
      savePosition();
      return;
    }
    const items: Resource[] = [];
    let position = 0;
    for (let i = from; i < to; i++) {
      if (i === pos) position = items.length;
      const r = queueItemResource(i);
      if (r) items.push(slimTrack(r));
    }
    savedWindow = { from, to, ids };
    const time = pendingSeek && !m.isPlaying ? pendingSeek.time : m.currentPlaybackTime || 0;
    const session: SavedSession = { items, position, time, context: playerStore.get().context, savedAt: Date.now(), playing: m.isPlaying };
    void cacheSet(QUEUE_KEY, session);
    savePosition();
  } catch (err) {
    log("couldn't save the session", err);
  }
}

/** Put the last queue back (paused at the same spot) after a restart. */
export async function restoreSession(): Promise<void> {
  void engineReady();
  // After a crash recovery (the window reloaded itself) pick the music back up
  // where it was, even if "resume last session" is off.
  try {
    await restoreSessionInner();
  } finally {
    sessionReady = true;
    const play = playAfterRestore;
    playAfterRestore = false;
    if (play && !playback().isPlaying && !isLocalMode()) {
      playerStore.set({ isPlaying: false });
      void togglePlay();
    }
  }
}

async function restoreSessionInner(): Promise<void> {
  const recovered = !!(window as unknown as { __orchardRecovered?: boolean }).__orchardRecovered;
  if (!playbackPrefs().resume && !recovered) return;
  let s = (await cacheGet<SavedSession>(QUEUE_KEY)) ?? null;
  if (!s) {
    // Sessions saved by older versions (localStorage).
    s = loadSetting<SavedSession | null>(SESSION_KEY, null);
  }
  try {
    localStorage.removeItem(`orchard.${SESSION_KEY}`); // frees space; the queue lives in IndexedDB now
  } catch {
    /* ignore */
  }
  // The latest position (saved more often than the queue, including on close).
  const p = loadSetting<SavedPos | null>(POS_KEY, null);
  if (s && p && p.savedAt >= s.savedAt - 1000) {
    const at = p.id ? s.items.findIndex((t) => t.id === p.id || t.attributes?.playParams?.id === p.id || t.attributes?.playParams?.catalogId === p.id) : -1;
    if (at >= 0) s = { ...s, position: at, time: p.time, playing: p.playing, savedAt: p.savedAt };
  }
  const changesBefore = userChangeAt;
  const shown = s?.items?.[s.position];
  if (s && shown && !playback().isPlaying) {
    // Show the saved song right away; the players can take a few seconds to start.
    playerStore.set({ nowPlaying: resourceNowPlaying(shown) });
    timeStore.set({ time: s.time, duration: (shown.attributes?.durationInMillis ?? 0) / 1000 });
    restoring = true;
  }
  try {
    await engineReady();
  } finally {
    restoring = false;
  }
  if (userChangeAt !== changesBefore) return; // you started something meanwhile
  driveWithEngine(!playback().isPlaying);
  if (s && !(onEngine() && filesOnEngine()) && s.items.some((t) => t.type === "local-songs")) {
    // Only the engine can play a queue with local files in it.
    const current = s.items[s.position];
    const items = s.items.filter((t) => t.type !== "local-songs");
    const at = items.indexOf(current);
    s = { ...s, items, position: Math.max(0, at), time: at < 0 ? 0 : s.time };
    if (!items.length) playerStore.set({ nowPlaying: null });
  }
  const m = playback();
  // (Apple's page may have put its own last song in the queue; ours wins unless it's playing.)
  if (!s?.items?.length || m.isPlaying) return;
  try {
    setContext(s.context);
    currentContext = s.items;
    await m.setQueue({ items: s.items, startWith: s.position, startPlaying: false });
    try {
      m.pause();
    } catch {
      /* ignore */
    }
    // Which item is our song? (Apple can drop songs, shifting positions.)
    const want = s.items[s.position];
    const items = m.queue?.items ?? [];
    let index = findInQueue(want, items, s.position);
    if (index < 0) index = Math.min(s.position, Math.max(0, items.length - 1));
    restoredStart = { index };
    const pp = want?.attributes?.playParams;
    const ids = [want?.id, pp?.id, pp?.catalogId, m.nowPlayingItem?.id, items[index]?.id].filter((x): x is string => !!x);
    pendingSeek = ids.length ? { id: ids[0], time: s.time, ids } : null;
    if (onEngine()) {
      // The engine keeps the spot itself: Play starts right there.
      if (s.time > 2) await m.seekToTime(s.time);
      pendingSeek = null;
      restoredStart = null;
    }
    syncQueue(m);
    // MusicKit often has no "now playing" until play is pressed: show the
    // saved song (and where it was) in the player bar anyway.
    const np = withContextArtwork(toNowPlaying(m.nowPlayingItem ?? items[index]), m.nowPlayingItem ?? items[index]) ?? (want ? resourceNowPlaying(want) : null);
    if (np) playerStore.set({ nowPlaying: np, position: index });
    const duration = m.currentPlaybackDuration || (want?.attributes?.durationInMillis ?? 0) / 1000;
    timeStore.set({ time: s.time, duration });
    syncMediaSession(np);
    log(`restored last session: ${s.items.length} songs`);
    if (recovered && s.playing && Date.now() - s.savedAt < 5 * 60_000) {
      log("recovered from a crash: resuming playback");
      await m.play();
    }
  } catch (err) {
    log("couldn't restore last session", err);
  }
}
setInterval(() => {
  try {
    if (!isLocalMode() && playback().isPlaying) savePosition();
  } catch {
    /* not ready */
  }
}, 5_000);
// Closing Orchard: save where we are (instant), and the queue if a save was pending.
const onClose = () => {
  if (!sessionReady) return;
  savePosition();
  if (sessionTimer) {
    clearTimeout(sessionTimer);
    sessionTimer = undefined;
    saveSession();
  }
};
window.addEventListener("pagehide", onClose);
window.addEventListener("beforeunload", onClose);

// ---------------------------------------------------------------------------
// Sleep timer
// ---------------------------------------------------------------------------

export const sleepStore = createStore<{ until: number | null; endOfSong: boolean }>({ until: null, endOfSong: false });
let sleepTimer: ReturnType<typeof setTimeout> | undefined;
let sleepEndOfSong = false;

function sleepAfterSong(m: MusicKitInstance): void {
  sleepEndOfSong = false;
  sleepStore.set({ until: null, endOfSong: false });
  endHold();
  void m.pause();
  notify("Sleep timer: paused after the song", 4000);
}

/** When the user last moved to another song themselves (skip, click, back). */
let userChangeAt = 0;
function noteUserChange(): void {
  userChangeAt = Date.now();
}
const userChangedRecently = () => Date.now() - userChangeAt < 4000;

async function sleepNow(): Promise<void> {
  clearTimeout(sleepTimer);
  sleepStore.set({ until: null, endOfSong: false });
  if (onEngine()) {
    // Turn the volume down over 2.5 s, pause, and put it back for next time.
    const v = playerStore.get().volume;
    for (let i = 24; i >= 0; i--) {
      applyVolume((v * i) / 25);
      await new Promise((r) => setTimeout(r, 100));
    }
    setTimeout(() => applyVolume(playerStore.get().volume), 600);
  } else await fadeOutQuick(2500);
  try {
    if (isLocalMode()) localEl?.pause();
    else await playback().pause();
  } catch {
    /* ignore */
  }
  notify("Sleep timer: paused", 4000);
}

/** minutes = 0 cancels; "end" = stop after the current song. */
export function setSleepTimer(minutes: number | "end"): void {
  clearTimeout(sleepTimer);
  sleepEndOfSong = minutes === "end";
  if (minutes === "end") {
    sleepStore.set({ until: null, endOfSong: true });
    notify("Sleep timer: stopping after this song", 2500);
    return;
  }
  if (!minutes) {
    sleepStore.set({ until: null, endOfSong: false });
    notify("Sleep timer off", 2000);
    return;
  }
  const until = Date.now() + minutes * 60_000;
  sleepStore.set({ until, endOfSong: false });
  sleepTimer = setTimeout(() => void sleepNow(), minutes * 60_000);
  notify(`Sleep timer: ${minutes >= 60 ? `${minutes / 60} hr` : `${minutes} min`}`, 2500);
}
