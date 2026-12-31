/**
 * Follows the player and counts plays and skips per song, for playlist
 * cleanup. Kept on this PC only (IndexedDB, and Orchard's daily backup).
 */
import { cacheRead, cacheSet } from "../lib/cache";
import { trackKeys } from "../lib/ids";
import { countOf, isPlay, isSkip, logKey, oftenSkipped, readLog, unplayed, unplayedFrom, type PlayLog, type SongCount } from "../lib/plays";
import { addListened } from "../lib/scrobble";
import { api } from "../musickit/bridge";
import { RepeatMode, type Resource } from "../musickit/types";
import { native } from "../native";
import { nowPlayingResource, playerStore, timeStore, userSkipped } from "./player";
import { statsStore } from "./stats";

const SAVE_KEY = "plays.v1";
let log: PlayLog = { since: Date.now(), songs: {} };

/** Called with the song's key when it starts or stops being one you often skip (or is skipped again). */
export const playsChanged = new Set<(key: string) => void>();

/** The log from the newest backup that has one (the saved copy is gone or unreadable). */
async function fromBackup(): Promise<PlayLog | null> {
  for (let i = 0; native.backup && i < 30; i++) {
    const text = await native.backup.read(i).catch(() => null);
    if (text === null) return null;
    try {
      const saved = readLog((JSON.parse(text) as { plays?: unknown }).plays);
      if (saved) return saved;
    } catch {
      /* a damaged file: try the one before it */
    }
  }
  return null;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const tooSlow = (ms: number) => wait(ms).then(() => Promise.reject(new Error("the database didn't answer")));

/** False when the saved counts couldn't be read: they may be fine, so they're never overwritten. */
let loaded = false;
let ready: Promise<void> | null = null;
export const playsReady = (): Promise<void> =>
  (ready ??= (async () => {
    for (let attempt = 1; attempt <= 3 && !loaded; attempt++) {
      try {
        const stored = await Promise.race([cacheRead(SAVE_KEY), tooSlow(5000)]);
        const saved = readLog(stored) ?? (await fromBackup());
        if (saved) log = saved;
        loaded = true;
        if (!saved) void cacheSet(SAVE_KEY, log); // the day counting began
      } catch (err) {
        console.warn("[orchard] couldn't read the play counts", err);
        await wait(2000);
      }
    }
  })());

let saving: ReturnType<typeof setTimeout> | undefined;
function save(): void {
  if (!loaded) return;
  clearTimeout(saving);
  saving = setTimeout(() => void cacheSet(SAVE_KEY, log), 2000);
}

/** The counts, or undefined if they aren't readable yet: the rest of the backup never waits for them. */
export async function playLogForBackup(): Promise<PlayLog | undefined> {
  await Promise.race([playsReady(), wait(3000)]);
  return loaded ? log : undefined;
}

async function add(key: string, what: "p" | "s"): Promise<void> {
  await playsReady();
  const e = (log.songs[key] ??= {});
  const often = () => oftenSkipped({ plays: e.p ?? 0, skips: e.s ?? 0 });
  const before = often();
  e[what] = (e[what] ?? 0) + 1;
  e.t = Date.now();
  save();
  if (before || often()) playsChanged.forEach((fn) => fn(key));
}

export const songCount = (t: Resource): SongCount => countOf(log, t);
export const countingSince = (): number => log.since;
export const unplayedSongsFrom = (): number => unplayedFrom(log);
export function unplayedIn(tracks: Resource[]): { index: number; track: Resource }[] {
  // Apple's own top lists know plays from before Orchard started counting.
  const top = new Set(Object.values(statsStore.get().periods).flatMap((p) => p.summary?.songs.map((s) => `c:${s.id}`) ?? []));
  return unplayed(log, tracks, top, Date.now());
}

// --- following playback --------------------------------------------------------

let current: { id: string } | null = null;
/** Looked up when it counts: a restored song starts before its queue is there. */
const currentKey = () => (current ? logKey(current.id, nowPlayingResource()) : null);
let listened = 0;
let lastPos: number | null = null;
let counted = false;
/** The last song's time, which stays in timeStore until the new song reports its own. */
let staleTime = 0;

function restart(): void {
  listened = 0;
  lastPos = null;
  counted = false;
}

function onTrack(): void {
  const { nowPlaying: np, mode } = playerStore.get();
  if (current?.id === np?.id) return;
  current = np && mode === "apple" ? { id: np.id } : null;
  staleTime = timeStore.get().time;
  restart();
}

function onTime(): void {
  if (!current) return;
  const { time, duration } = timeStore.get();
  if (lastPos === null && time > 0 && time === staleTime) return;
  // The same song from the top again (repeat one, or pressing Previous).
  if (counted && lastPos !== null && time < 3 && lastPos > time + 5) restart();
  listened = addListened(listened, lastPos, time, playerStore.get().isPlaying);
  lastPos = time;
  if (counted || !isPlay(listened, duration)) return;
  counted = true;
  const key = currentKey();
  if (key) void add(key, "p");
}

function onSkip(): void {
  // Skipped before the song reported anything: it's at the start, and its length comes from the list.
  const duration = timeStore.get().duration || (nowPlayingResource()?.attributes?.durationInMillis ?? 0) / 1000;
  const { queue, position, repeat } = playerStore.get();
  if (position >= queue.length - 1 && repeat !== RepeatMode.all) return; // nothing to skip to
  const key = currentKey();
  if (!key || counted || !isSkip(listened, lastPos ?? 0, duration)) return;
  counted = true;
  void add(key, "s");
}

/**
 * Apple's Recently Played covers every device but only holds the last 200
 * songs, so it's read regularly: a song heard on your phone isn't "not played".
 */
async function noteRecent(): Promise<void> {
  await playsReady();
  const now = Date.now();
  for (let offset = 0; offset < 200; offset += 30) {
    const page = await api("/v1/me/recent/played/tracks", { types: "songs,library-songs", limit: 30, offset }, { background: true });
    for (const t of page.data ?? []) {
      const key = logKey(t.id, t);
      if (key) (log.songs[key] ??= {}).h = now;
    }
    if (!page.next) break;
  }
  save();
}

let started = false;
export function startPlays(): void {
  if (started) return;
  started = true;
  void playsReady();
  playerStore.subscribe(onTrack);
  timeStore.subscribe(onTime);
  userSkipped.add(onSkip);
  onTrack();
  const recent = () => {
    if (playerStore.get().authorized) void noteRecent().catch((err) => console.warn("[orchard] couldn't read Recently Played", err));
  };
  setTimeout(recent, 45_000);
  setInterval(recent, 3 * 60 * 60_000);
}

/** Does this song count under that key? */
export const isKeyOf = (key: string, t: Resource): boolean => trackKeys(t).includes(key);
