/**
 * "New from your artists": every Friday (or on the next launch if Orchard
 * was closed), look at your primary playlist, take every artist with at
 * least N songs in it, and collect anything they released recently.
 *
 * Releases stay on the list until you remove them (so nothing slips by if
 * you miss a week). Removed releases are remembered and never come back,
 * but can be restored from the "Removed" list.
 */
import { api, storefront } from "../musickit/bridge";
import type { Resource } from "../musickit/types";
import { isoDay, pickSearchHit, scanDue, topArtists, voteArtist, type TopArtist } from "../lib/artists";
export { addedCount, indexPlaylist, type PlaylistIndex } from "../lib/artists";
import { cacheGet, cacheSet } from "../lib/cache";
import { withRetry } from "../lib/paging";
import { revalidate } from "./collections";
import { notify } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

export type ReleaseConfig = {
  playlistId: string | null;
  /** Artists need at least this many songs in the playlist ("more than 5" = 6). */
  minSongs: number;
  /** Scan day: 0 = Sunday ... 5 = Friday. */
  day: number;
};

export type Release = {
  id: string;
  name: string;
  artistName: string;
  artistId: string;
  releaseDate: string;
  artwork?: string;
  isSingle?: boolean;
  trackCount?: number;
  foundAt: number;
  /** The release's songs (catalog ids + names), to tell what you've already added. */
  tracks?: { id: string; name: string }[];
};

const DEFAULT_CONFIG: ReleaseConfig = { playlistId: null, minSongs: 6, day: 5 };
const RESULTS_KEY = "releases:v1";
const DISMISSED_KEY = "releases:dismissed:v1";
/** Most releases kept on the list (newest first) - months of a big playlist's artists. */
export const MAX_KEEP = 500;
const MAX_DISMISSED = 3000;

export const releasesStore = createStore({
  config: loadSetting<ReleaseConfig>("releases.config", DEFAULT_CONFIG),
  lastRun: loadSetting<number | null>("releases.lastRun", null),
  lastSeen: loadSetting<number>("releases.lastSeen", 0),
  results: [] as Release[],
  dismissed: [] as Release[],
  loaded: false,
  running: false,
  progress: { done: 0, total: 0, phase: "" },
  artistCount: 0,
});

export function setReleaseConfig(patch: Partial<ReleaseConfig>): void {
  const config = { ...releasesStore.get().config, ...patch };
  releasesStore.set({ config });
  saveSetting("releases.config", config);
}

export function markReleasesSeen(): void {
  const now = Date.now();
  releasesStore.set({ lastSeen: now });
  saveSetting("releases.lastSeen", now);
}

export function unseenCount(s = releasesStore.get()): number {
  return s.results.filter((r) => r.foundAt > s.lastSeen).length;
}

let loading: Promise<void> | null = null;
function loadResults(): Promise<void> {
  if (releasesStore.get().loaded) return Promise.resolve();
  loading ??= (async () => {
    const [saved, dismissed] = await Promise.all([cacheGet<Release[]>(RESULTS_KEY), cacheGet<Release[]>(DISMISSED_KEY)]);
    releasesStore.set({ results: saved ?? [], dismissed: dismissed ?? [], loaded: true });
    void fillTracks();
  })();
  return loading;
}

async function save(patch: { results?: Release[]; dismissed?: Release[] }): Promise<void> {
  releasesStore.set(patch);
  if (patch.results) await cacheSet(RESULTS_KEY, patch.results);
  if (patch.dismissed) await cacheSet(DISMISSED_KEY, patch.dismissed);
}

/** Remove releases from the list for good (they won't be found again). */
export async function dismissReleases(ids: string[]): Promise<void> {
  await loadResults();
  const drop = new Set(ids);
  const { results, dismissed } = releasesStore.get();
  const removed = results.filter((r) => drop.has(r.id));
  await save({
    results: results.filter((r) => !drop.has(r.id)),
    dismissed: [...removed, ...dismissed.filter((r) => !drop.has(r.id))].slice(0, MAX_DISMISSED),
  });
}

/** Put a removed release back on the list. */
export async function restoreRelease(id: string): Promise<void> {
  const { results, dismissed } = releasesStore.get();
  const r = dismissed.find((x) => x.id === id);
  if (!r) return;
  await save({ results: sortReleases([r, ...results.filter((x) => x.id !== id)]), dismissed: dismissed.filter((x) => x.id !== id) });
}

function sortReleases(list: Release[]): Release[] {
  return [...list].sort((x, y) => y.releaseDate.localeCompare(x.releaseDate) || x.artistName.localeCompare(y.artistName));
}

// --- which songs of a release are already in your playlist --------------------------

/** Look up the songs on releases that don't have them yet (100 albums per request). */
async function fillTracks(): Promise<void> {
  const { results } = releasesStore.get();
  const missing = results.filter((r) => !r.tracks).map((r) => r.id);
  if (!missing.length) return;
  const found = new Map<string, { id: string; name: string }[]>();
  for (let i = 0; i < missing.length; i += 100) {
    try {
      const page = await withRetry(() => api(`/v1/catalog/${storefront()}/albums`, { ids: missing.slice(i, i + 100).join(",") }));
      for (const al of page.data ?? []) {
        const tracks = al.relationships?.tracks?.data ?? [];
        found.set(al.id, tracks.map((t) => ({ id: t.id, name: t.attributes?.name ?? "" })));
      }
    } catch (err) {
      console.warn("[orchard] couldn't load release tracks", err);
    }
  }
  if (!found.size) return;
  const latest = releasesStore.get().results;
  await save({ results: latest.map((r) => (found.has(r.id) ? { ...r, tracks: found.get(r.id) } : r)) });
}

/** The release's songs as catalog resources (for playing / adding to playlists). */
export async function releaseSongs(r: Release): Promise<Resource[]> {
  const page = await api(`/v1/catalog/${storefront()}/albums/${r.id}/tracks`, { limit: 100 });
  return page.data ?? [];
}

// --- artist name -> catalog id (cached) -----------------------------------------------
//
// Names are ambiguous (LiSA, the Japanese singer, vs LISA from BLACKPINK), so
// the artist is taken from the artists Apple credits on *your* songs. Name
// search is only the fallback, preferring the exact spelling.

type Resolved = { id: string | null; via: "songs" | "search" };
const ID_CACHE_KEY = "releases.artistIds.v2";
const idCache: Record<string, Resolved> = loadSetting(ID_CACHE_KEY, {});
/** Bumped when artist matching changes; old results from wrong artists get cleaned up once. */
const RESOLVER_VERSION = 2;

async function resolveArtists(artists: TopArtist[], onProgress: (done: number) => void): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const todo = artists.filter((a) => {
    const c = idCache[a.key];
    // Re-check name-search guesses once we have songs to go by.
    if (c && (c.via === "songs" || !a.songs.length)) {
      out.set(a.key, c.id);
      return false;
    }
    return true;
  });

  // 1) Look up a few of your songs per artist, with their credited artists.
  const songIds = [...new Set(todo.flatMap((a) => a.songs.slice(0, 3)))];
  const songArtists = new Map<string, { id: string; name?: string }[]>();
  for (let i = 0; i < songIds.length; i += 300) {
    try {
      const page = await withRetry(() => api(`/v1/catalog/${storefront()}/songs`, { ids: songIds.slice(i, i + 300).join(","), include: "artists" }));
      for (const song of page.data ?? []) {
        songArtists.set(
          song.id,
          (song.relationships?.artists?.data ?? []).map((ar) => ({ id: ar.id, name: ar.attributes?.name }))
        );
      }
    } catch (err) {
      console.warn("[orchard] couldn't look up songs' artists", err);
    }
  }

  let done = artists.length - todo.length;
  onProgress(done);
  for (const a of todo) {
    let res: Resolved | null = null;
    const id = voteArtist(a.key, a.songs.map((sid) => songArtists.get(sid) ?? []));
    if (id) res = { id, via: "songs" };
    else {
      // 2) Fall back to searching by name.
      try {
        const page = await withRetry(() => api(`/v1/catalog/${storefront()}/search`, { term: a.name, types: "artists", limit: 10 }));
        const hits = (page.results?.artists?.data ?? []).map((h) => ({ id: h.id, name: h.attributes?.name }));
        res = { id: pickSearchHit(a.name, hits), via: "search" };
      } catch (err) {
        console.warn("[orchard] artist search failed for", a.name, err);
      }
    }
    if (res) {
      idCache[a.key] = res;
      out.set(a.key, res.id);
    }
    onProgress(++done);
  }
  saveSetting(ID_CACHE_KEY, idCache);
  return out;
}

async function recentReleases(artistId: string, since: string, today: string): Promise<Resource[]> {
  const page = await withRetry(() =>
    api(`/v1/catalog/${storefront()}/artists/${artistId}`, { views: "latest-release,singles,full-albums" })
  );
  const views = page.data?.[0]?.views ?? {};
  const out = new Map<string, Resource>();
  for (const v of Object.values(views)) {
    for (const r of v?.data ?? []) {
      const d = r.attributes?.releaseDate;
      if (d && d >= since && d <= today) out.set(r.id, r);
    }
  }
  return [...out.values()];
}

// --- the scan ------------------------------------------------------------------------------

let running: Promise<void> | null = null;

export function runReleaseScan(opts: { manual?: boolean } = {}): Promise<void> {
  if (!running) running = scan(opts).finally(() => (running = null));
  return running;
}

async function scan({ manual }: { manual?: boolean }): Promise<void> {
  const { config, lastRun } = releasesStore.get();
  if (!config.playlistId) return;
  await loadResults();
  releasesStore.set({ running: true, progress: { done: 0, total: 0, phase: "Reading your playlist…" } });
  try {
    const playlist = await revalidate("playlist", config.playlistId);
    const artists = topArtists(playlist.tracks, config.minSongs);
    releasesStore.set({ artistCount: artists.length, progress: { done: 0, total: artists.length, phase: "Matching artists…" } });
    const ids = await resolveArtists(artists, (d) =>
      releasesStore.set({ progress: { done: d, total: artists.length, phase: "Matching artists…" } })
    );
    releasesStore.set({ progress: { done: 0, total: artists.length, phase: "Checking artists…" } });

    // Look back a week, or further if scans were missed (max 30 days).
    const now = new Date();
    const days = Math.min(30, Math.max(7, lastRun ? Math.ceil((now.getTime() - lastRun) / 86_400_000) + 1 : 7));
    const since = isoDay(new Date(now.getTime() - days * 86_400_000));
    const today = isoDay(now);

    const blocked = new Set(releasesStore.get().dismissed.map((r) => r.id));
    const found: Release[] = [];
    const seenArtistIds = new Set<string>();
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < artists.length) {
        const a = artists[next++];
        try {
          const id = ids.get(a.key) ?? null;
          if (id && !seenArtistIds.has(id)) {
            seenArtistIds.add(id);
            for (const r of await recentReleases(id, since, today)) {
              if (blocked.has(r.id)) continue;
              const at = r.attributes ?? {};
              found.push({
                id: r.id,
                name: at.name ?? "",
                artistName: at.artistName ?? a.name,
                artistId: id,
                releaseDate: at.releaseDate ?? today,
                artwork: at.artwork?.url,
                isSingle: at.isSingle,
                trackCount: at.trackCount,
                foundAt: Date.now(),
              });
            }
          }
        } catch (err) {
          console.warn("[orchard] release check failed for", a.name, err);
        }
        done++;
        releasesStore.set({ progress: { done, total: artists.length, phase: "Checking artists…" } });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    // Merge with earlier results (keep the original "found" time). Nothing
    // expires: releases stay until you remove them, up to MAX_KEEP.
    let prev = releasesStore.get().results;
    // One-time cleanup after artist matching improved: drop releases from
    // artists that only matched by name (e.g. LISA instead of LiSA).
    if (loadSetting<number>("releases.resolver", 1) < RESOLVER_VERSION) {
      const valid = new Set([...ids.values()].filter(Boolean));
      const wrong = prev.filter((r) => !valid.has(r.artistId));
      if (wrong.length) {
        console.info("[orchard] dropping releases from mismatched artists", wrong.map((r) => `${r.artistName} – ${r.name}`));
        prev = prev.filter((r) => valid.has(r.artistId));
      }
      saveSetting("releases.resolver", RESOLVER_VERSION);
    }
    const byId = new Map(prev.map((r) => [r.id, r]));
    let added = 0;
    for (const r of found) {
      if (!byId.has(r.id)) {
        byId.set(r.id, r);
        added++;
      }
    }
    const results = sortReleases([...byId.values()]).slice(0, MAX_KEEP);
    await save({ results });
    const ranAt = Date.now();
    saveSetting("releases.lastRun", ranAt);
    releasesStore.set({ lastRun: ranAt });
    await fillTracks();
    if (added) notify(`${added} new release${added === 1 ? "" : "s"} from your artists`, 5000);
    else if (manual) notify("No new releases from your artists this week.", 4000);
  } catch (err) {
    console.error("[orchard] release scan failed", err);
    notify(`New-release check failed: ${err instanceof Error ? err.message : String(err)}`, 8000);
  } finally {
    releasesStore.set({ running: false, progress: { done: 0, total: 0, phase: "" } });
  }
}

/** Load saved results now; check every 30 minutes whether a scheduled scan is due. */
let scheduled = false;
export function startReleaseSchedule(): void {
  if (scheduled) return;
  scheduled = true;
  void loadResults();
  const check = () => {
    const { config, lastRun } = releasesStore.get();
    if (config.playlistId && scanDue(lastRun, new Date(), config.day)) void runReleaseScan();
  };
  setTimeout(check, 20_000);
  setInterval(check, 30 * 60_000);
}
