/**
 * Discover: artists you don't have yet, picked from what you already play.
 *
 *  seeds  = the artists with the most songs in your playlists
 *  source = Apple Music's "similar artists" for each seed, plus Last.fm's
 *           similar-artist scores when a Last.fm API key is set up
 *  score  = how many of your favorites point at a candidate, and how strongly
 *  filter = anyone already in your playlists, on your Listen List, or dismissed
 */
import { api, storefront } from "../musickit/bridge";
import { artistKey, pickSearchHit, topArtists } from "../lib/artists";
import { scoreCandidates, type SimilarHit } from "../lib/discover";
import { cacheGet, cacheSet } from "../lib/cache";
import { readCache } from "./collections";
import { lastfmSimilar, lastfmStore } from "./lastfm";
import { listStore } from "./listenlist";
import { libraryStore } from "./membership";
import { releasesStore } from "./releases";
import { createStore, loadSetting, saveSetting } from "./store";
import type { Resource } from "../musickit/types";

export type DiscoverPick = { key: string; name: string; id?: string; artwork?: string; genre?: string; because: string[]; score: number };

const CACHE = "discover:v1";
const DISMISSED = "discover.dismissed";

export const discoverStore = createStore({
  picks: [] as DiscoverPick[],
  builtAt: 0,
  loaded: false,
  running: false,
  progress: { done: 0, total: 0 },
  usedLastfm: false,
  error: null as string | null,
});

const idCache: Record<string, string | null> = loadSetting("discover.ids", {});

async function catalogId(name: string): Promise<string | null> {
  const key = artistKey(name);
  if (key in idCache) return idCache[key];
  try {
    const page = await api(`/v1/catalog/${storefront()}/search`, { term: name, types: "artists", limit: 10 });
    const hits = page.results?.artists?.data ?? [];
    idCache[key] = pickSearchHit(name, hits.map((h) => ({ id: h.id, name: h.attributes?.name })));
  } catch {
    return null;
  }
  saveSetting("discover.ids", idCache);
  return idCache[key];
}

async function appleSimilar(id: string): Promise<Resource[]> {
  try {
    const page = await api(`/v1/catalog/${storefront()}/artists/${id}`, { views: "similar-artists" });
    return page.data?.[0]?.views?.["similar-artists"]?.data ?? [];
  } catch {
    return [];
  }
}

/** All the playlists' songs we have cached, for seeds and the "already know" filter. */
async function yourSongs(): Promise<Resource[]> {
  const out: Resource[] = [];
  for (const p of libraryStore.get().playlists) {
    const c = await readCache("playlist", p.id);
    if (c) out.push(...c.tracks);
  }
  return out;
}

export async function loadDiscover(): Promise<void> {
  if (discoverStore.get().loaded) return;
  const saved = await cacheGet<{ picks: DiscoverPick[]; builtAt: number; usedLastfm: boolean }>(CACHE);
  discoverStore.set({ loaded: true, ...(saved ?? {}) });
  // Refresh weekly.
  if (!saved || Date.now() - saved.builtAt > 7 * 86_400_000) void buildDiscover();
}

let running: Promise<void> | null = null;
export function buildDiscover(): Promise<void> {
  running ??= (async () => {
    discoverStore.set({ running: true, error: null, progress: { done: 0, total: 0 } });
    try {
      const primary = releasesStore.get().config.playlistId;
      const all = await yourSongs();
      const primaryTracks = primary ? (await readCache("playlist", primary))?.tracks ?? [] : [];
      const seedsFrom = primaryTracks.length > 50 ? primaryTracks : all;
      const seeds = topArtists(seedsFrom, 3).slice(0, 30);
      if (!seeds.length) throw new Error("Play or add some music first: Discover learns from the artists in your playlists.");

      const known = new Set<string>();
      for (const t of all) for (const k of [t.attributes?.artistName ?? "", ...(t.attributes?.artistName ?? "").split(/\s*(?:,|&|feat\.?)\s*/i)]) known.add(artistKey(k));
      for (const x of listStore.get().items) known.add(x.key.split("#")[0]);
      for (const k of loadSetting<string[]>(DISMISSED, [])) known.add(k);

      const useLastfm = lastfmStore.get().status.configured;
      const hits: SimilarHit[] = [];
      const meta = new Map<string, { name: string; id?: string; artwork?: string; genre?: string }>();
      let done = 0;
      discoverStore.set({ progress: { done: 0, total: seeds.length } });
      let next = 0;
      const worker = async () => {
        while (next < seeds.length) {
          const seed = seeds[next++];
          const weight = Math.log2(1 + seed.count);
          const id = await catalogId(seed.name);
          if (id) {
            const sim = await appleSimilar(id);
            sim.forEach((a, rank) => {
              const name = a.attributes?.name ?? "";
              if (!name) return;
              hits.push({ seed: seed.name, weight, name, strength: 0.9 - rank * 0.03 });
              meta.set(artistKey(name), { name, id: a.id, artwork: a.attributes?.artwork?.url, genre: a.attributes?.genreNames?.[0] });
            });
          }
          if (useLastfm) {
            for (const s of await lastfmSimilar(seed.name, 25)) hits.push({ seed: seed.name, weight, name: s.name, strength: s.match });
          }
          discoverStore.set({ progress: { done: ++done, total: seeds.length } });
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);

      const ranked = scoreCandidates(hits, known).slice(0, 36);
      // Last.fm-only names: find them on Apple Music for artwork and links.
      const picks: DiscoverPick[] = [];
      for (const c of ranked) {
        let m = meta.get(c.key);
        if (!m) {
          const id = await catalogId(c.name);
          if (!id) continue;
          try {
            const page = await api(`/v1/catalog/${storefront()}/artists/${id}`);
            const a = page.data?.[0];
            m = { name: a?.attributes?.name ?? c.name, id, artwork: a?.attributes?.artwork?.url, genre: a?.attributes?.genreNames?.[0] };
          } catch {
            m = { name: c.name, id };
          }
        }
        picks.push({ key: c.key, name: m.name, id: m.id, artwork: m.artwork, genre: m.genre, because: c.because, score: c.score });
        if (picks.length >= 24) break;
      }
      const builtAt = Date.now();
      discoverStore.set({ picks, builtAt, usedLastfm: useLastfm });
      await cacheSet(CACHE, { picks, builtAt, usedLastfm: useLastfm });
    } catch (err) {
      discoverStore.set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      discoverStore.set({ running: false });
      running = null;
    }
  })();
  return running;
}

/** "Not interested": hide for good. */
export function dismissPick(key: string): void {
  const list = loadSetting<string[]>(DISMISSED, []);
  saveSetting(DISMISSED, [...list, key].slice(-2000));
  removePick(key);
}

export function removePick(key: string): void {
  const picks = discoverStore.get().picks.filter((p) => p.key !== key);
  discoverStore.set({ picks });
  void cacheSet(CACHE, { picks, builtAt: discoverStore.get().builtAt, usedLastfm: discoverStore.get().usedLastfm });
}
