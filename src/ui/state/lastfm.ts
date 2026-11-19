/**
 * Last.fm scrobbling: "now playing" when a song starts, a scrobble once
 * you've listened to half of it (or 4 minutes). Failed scrobbles are queued
 * and retried, so nothing is lost offline.
 */
import { addListened, mainArtist, scrobbleThreshold } from "../lib/scrobble";
import { native, type LastfmStatus } from "../native";
import { playerStore, timeStore } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

export type LastfmSettings = { enabled: boolean; mainArtistOnly: boolean; loveSync: boolean };

export const lastfmStore = createStore({
  available: !!native.lastfm,
  status: { configured: false, connected: false, user: null, apiKey: "" } as LastfmStatus,
  settings: { enabled: true, mainArtistOnly: true, loveSync: true, ...loadSetting<Partial<LastfmSettings>>("lastfm", {}) } as LastfmSettings,
  scrobbled: loadSetting<number>("lastfm.count", 0),
  queued: 0,
  lastError: null as string | null,
});

export function setLastfmSettings(patch: Partial<LastfmSettings>): void {
  const settings = { ...lastfmStore.get().settings, ...patch };
  lastfmStore.set({ settings });
  saveSetting("lastfm", settings);
}

export async function refreshLastfm(): Promise<void> {
  if (!native.lastfm) return;
  try {
    lastfmStore.set({ status: await native.lastfm.status() });
  } catch {
    /* ignore */
  }
}

const active = () => {
  const s = lastfmStore.get();
  return !!native.lastfm && s.status.connected && s.settings.enabled;
};

type Scrobble = { artist: string; track: string; album?: string; duration?: number; timestamp: number };
const QUEUE_KEY = "lastfm.queue";
let queue: Scrobble[] = loadSetting<Scrobble[]>(QUEUE_KEY, []);

function saveQueue(): void {
  saveSetting(QUEUE_KEY, queue.slice(-500));
  lastfmStore.set({ queued: queue.length });
}

/** Send queued scrobbles (up to 50 per request, as Last.fm allows). */
async function flush(): Promise<void> {
  if (!active() || !queue.length) return;
  const batch = queue.slice(0, 50);
  const params: Record<string, string> = {};
  batch.forEach((s, i) => {
    params[`artist[${i}]`] = s.artist;
    params[`track[${i}]`] = s.track;
    params[`timestamp[${i}]`] = String(s.timestamp);
    if (s.album) params[`album[${i}]`] = s.album;
    if (s.duration) params[`duration[${i}]`] = String(Math.round(s.duration));
  });
  try {
    await native.lastfm!.call("track.scrobble", params, { signed: true, post: true });
    queue = queue.slice(batch.length);
    const scrobbled = lastfmStore.get().scrobbled + batch.length;
    saveSetting("lastfm.count", scrobbled);
    lastfmStore.set({ scrobbled, lastError: null });
    saveQueue();
    if (queue.length) void flush();
  } catch (err) {
    const code = (err as { code?: number }).code;
    lastfmStore.set({ lastError: err instanceof Error ? err.message : String(err) });
    // 9 = invalid session: needs reconnecting. Keep the queue either way.
    if (code === 9) void refreshLastfm();
  }
}

// --- following playback --------------------------------------------------------

let current: { id: string; artist: string; track: string; album: string; started: number } | null = null;
let listened = 0;
let lastPos: number | null = null;
let done = false;

function onTrack(): void {
  const np = playerStore.get().nowPlaying;
  if (current?.id === np?.id) return;
  current = np
    ? {
        id: np.id,
        artist: lastfmStore.get().settings.mainArtistOnly ? mainArtist(np.artist) : np.artist,
        track: np.title,
        album: np.album,
        started: Math.floor(Date.now() / 1000),
      }
    : null;
  listened = 0;
  lastPos = null;
  done = false;
  if (current && active()) {
    const c = current;
    void native.lastfm!
      .call("track.updateNowPlaying", { artist: c.artist, track: c.track, ...(c.album ? { album: c.album } : {}) }, { signed: true, post: true })
      .catch(() => {});
  }
}

function onTime(): void {
  if (!current || done) return;
  const { time, duration } = timeStore.get();
  const playing = playerStore.get().isPlaying;
  listened = addListened(listened, lastPos, time, playing);
  lastPos = time;
  const need = scrobbleThreshold(duration);
  if (need !== null && listened >= need) {
    done = true;
    if (!lastfmStore.get().settings.enabled) return;
    queue.push({ artist: current.artist, track: current.track, album: current.album || undefined, duration, timestamp: current.started });
    saveQueue();
    void flush();
  }
}

/** Mirror a Love in Orchard to Last.fm (if enabled). */
export function lastfmLove(artist: string, track: string, love: boolean): void {
  if (!active() || !lastfmStore.get().settings.loveSync) return;
  void native.lastfm!
    .call(love ? "track.love" : "track.unlove", { artist: lastfmStore.get().settings.mainArtistOnly ? mainArtist(artist) : artist, track }, { signed: true, post: true })
    .catch(() => {});
}

/** Similar artists from Last.fm (no login needed, just the API key). */
export async function lastfmSimilar(artist: string, limit = 20): Promise<{ name: string; match: number }[]> {
  if (!native.lastfm || !lastfmStore.get().status.configured) return [];
  try {
    const res = (await native.lastfm.call("artist.getSimilar", { artist, limit: String(limit), autocorrect: "1" })) as {
      similarartists?: { artist?: { name: string; match: string }[] };
    };
    return (res.similarartists?.artist ?? []).map((a) => ({ name: a.name, match: Number(a.match) || 0 }));
  } catch {
    return [];
  }
}

let started = false;
export function startLastfm(): void {
  if (started || !native.lastfm) return;
  started = true;
  lastfmStore.set({ queued: queue.length });
  void refreshLastfm().then(() => void flush());
  playerStore.subscribe(onTrack);
  timeStore.subscribe(onTime);
  setInterval(() => void flush(), 5 * 60_000);
  window.addEventListener("online", () => void flush());
}
