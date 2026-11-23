/**
 * Home's data: the user's chosen shuffle playlist, and the Recently Played /
 * Recently Added shelves. The shelves show the last copy at once (IndexedDB),
 * refresh in the background, and keep a per-section error so a failed load
 * says so instead of looking like "nothing there".
 */
import type { Resource } from "../musickit/types";
import { recentlyAdded, recentlyPlayed } from "../musickit/library";
import { cacheGet, cacheSet } from "../lib/cache";
import { playerStore } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

// --- the daily shuffle playlist (picked by the user, never matched by name) ---

export type ShufflePick = { id: string; name: string };
export const shuffleStore = createStore<{ pick: ShufflePick | null }>({ pick: loadSetting<ShufflePick | null>("home.shufflePlaylist", null) });

export function setShufflePlaylist(p: Resource | null): void {
  const pick = p ? { id: p.id, name: p.attributes?.name ?? "Playlist" } : null;
  shuffleStore.set({ pick });
  saveSetting("home.shufflePlaylist", pick);
}

// --- shelves -------------------------------------------------------------

export type SectionState = { items: Resource[]; loaded: boolean; error: string | null; refreshing: boolean };
const empty = (): SectionState => ({ items: [], loaded: false, error: null, refreshing: false });

export const homeStore = createStore<{ played: SectionState; added: SectionState }>({ played: empty(), added: empty() });

type Key = "played" | "added";
const LOADERS: Record<Key, () => Promise<Resource[]>> = { played: recentlyPlayed, added: recentlyAdded };
const CACHE_KEY = (k: Key) => `home.${k}.v1`;
const lastLoad: Record<Key, number> = { played: 0, added: 0 };

/** Plain-language reason for a failed load (no raw API text). */
function reasonOf(err: unknown): string {
  const text = String((err as { message?: string })?.message ?? err);
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "You're offline.";
  if (/401|403|unauthori/i.test(text)) return "Apple Music didn't accept the request. Try signing in again.";
  if (/429/.test(text)) return "Apple Music is busy. Try again in a moment.";
  return "Apple Music didn't answer.";
}

async function loadSection(k: Key, opts: { minAgeMs?: number } = {}): Promise<void> {
  const cur = homeStore.get()[k];
  if (cur.refreshing || Date.now() - lastLoad[k] < (opts.minAgeMs ?? 0)) return;
  lastLoad[k] = Date.now();
  const set = (patch: Partial<SectionState>) => homeStore.set({ [k]: { ...homeStore.get()[k], ...patch } });
  if (!cur.loaded) {
    const cached = await cacheGet<Resource[]>(CACHE_KEY(k));
    if (cached?.length && !homeStore.get()[k].loaded) set({ items: cached, loaded: true });
  }
  set({ refreshing: true });
  try {
    const items = await LOADERS[k]();
    set({ items, loaded: true, error: null, refreshing: false });
    void cacheSet(CACHE_KEY(k), items);
  } catch (err) {
    console.warn(`[orchard] home: couldn't load ${k}`, err);
    // Keep showing the last copy if there is one; say what went wrong either way.
    set({ loaded: true, error: reasonOf(err), refreshing: false });
  }
}

/** Called when Home opens: cached copy now, fresh copy in the background. */
export function refreshHome(): void {
  void loadSection("played", { minAgeMs: 20_000 });
  void loadSection("added", { minAgeMs: 120_000 });
}

export function retrySection(k: Key): void {
  lastLoad[k] = 0;
  void loadSection(k);
}

// Recently Played changes as you listen: refresh a little after the song
// changes (Apple records a play after some seconds), at most twice a minute.
let lastSong: string | null = null;
let playedTimer: ReturnType<typeof setTimeout> | undefined;
playerStore.subscribe(() => {
  const id = playerStore.get().nowPlaying?.id ?? null;
  if (id === lastSong) return;
  lastSong = id;
  if (!homeStore.get().played.loaded) return;
  clearTimeout(playedTimer);
  playedTimer = setTimeout(() => void loadSection("played", { minAgeMs: 30_000 }), 12_000);
});
