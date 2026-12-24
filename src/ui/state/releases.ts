/**
 * "New from your artists": every few hours, look at your primary playlist,
 * take every artist with at least N songs in it, and collect anything new by
 * them: albums and singles, guest spots, and songs that are already out from
 * an album that isn't (what counts is in lib/releases.ts).
 *
 * Every check looks back a month, so something Apple adds late, or that a
 * failed check missed, still turns up. Releases stay on the list until you
 * remove them. Removed releases are remembered and never come back, but can
 * be restored from the "Removed" list.
 */
import { api, storefront } from "../musickit/bridge";
import type { Resource } from "../musickit/types";
import { addedCount, indexPlaylist, isoDay, pickSearchHit, topArtists, voteArtist, type TopArtist } from "../lib/artists";
import { findNew, KnownSongs, lookBackDays, needsMore, newSongsOn, RELEASE_VIEWS, releaseKey, scanDue, type Finds, type Range, type Watched } from "../lib/releases";
export { addedCount, indexPlaylist, type PlaylistIndex } from "../lib/artists";
import { cacheGet, cacheSet } from "../lib/cache";
import { withRetry } from "../lib/paging";
import { splitNext } from "../lib/queue";
import { revalidate } from "./collections";
import { notify } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

export type ReleaseConfig = {
  playlistId: string | null;
  /** Artists need at least this many songs in the playlist ("more than 5" = 6). */
  minSongs: number;
  everyHours: number;
  /** Also songs by others that your artists are on. */
  guests: boolean;
};

export type Release = {
  id: string;
  /** A single song rather than an album or single (`id` is the song's). */
  isSong?: boolean;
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

const DEFAULT_CONFIG: ReleaseConfig = { playlistId: null, minSongs: 6, everyHours: 4, guests: true };
const RESULTS_KEY = "releases:v1";
const DISMISSED_KEY = "releases:dismissed:v1";
/** Most releases kept on the list (newest first) - months of a big playlist's artists. */
export const MAX_KEEP = 500;
const MAX_DISMISSED = 3000;

export const releasesStore = createStore({
  config: { ...DEFAULT_CONFIG, ...loadSetting<Partial<ReleaseConfig>>("releases.config", {}) } as ReleaseConfig,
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
  if (r.isSong) return (await api(`/v1/catalog/${storefront()}/songs`, { ids: r.id })).data ?? [];
  const page = await api(`/v1/catalog/${storefront()}/albums/${r.id}/tracks`, { limit: 100 });
  return page.data ?? [];
}

// --- artist name -> catalog id (cached) -----------------------------------------------
//
// Names are ambiguous (LiSA, the Japanese singer, vs LISA from BLACKPINK), so
// the artist is taken from the artists Apple credits on *your* songs. Name
// search is only the fallback, preferring the exact spelling.

type Resolved = { id: string | null; via: "songs" | "search"; at?: number };
/** A match by name (or none) is looked at again after this long. */
const RECHECK_MS = 14 * 86_400_000;
const ID_CACHE_KEY = "releases.artistIds.v2";
const idCache: Record<string, Resolved> = loadSetting(ID_CACHE_KEY, {});
/** Bumped when artist matching changes; old results from wrong artists get cleaned up once. */
const RESOLVER_VERSION = 2;

async function resolveArtists(artists: TopArtist[], onProgress: (done: number) => void): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const todo = artists.filter((a) => {
    const c = idCache[a.key];
    // Re-check name-search guesses once we have songs to go by.
    if (c && (c.via === "songs" || !a.songs.length || Date.now() - (c.at ?? 0) < RECHECK_MS)) {
      out.set(a.key, c.id);
      return false;
    }
    return true;
  });

  // 1) Look up a few of your songs per artist, with their credited artists.
  const songIds = [...new Set(todo.flatMap((a) => a.songs.slice(0, 3)))];
  const songArtists = new Map<string, { id: string; name?: string }[]>();
  let lookedUp = true;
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
      lookedUp = false;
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
        res = { id: pickSearchHit(a.name, hits), via: "search", at: lookedUp ? Date.now() : 0 };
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

type ArtistViews = Record<string, { data?: Resource[]; next?: string } | undefined>;
/** Artists per request. */
const BATCH = 25;

/** The artists' pages. A group Apple refuses is tried in halves, so one bad artist can't hide the others. */
async function artistPages(ids: string[], background: boolean): Promise<Map<string, { name?: string; views: ArtistViews }>> {
  try {
    const page = await withRetry(() => api(`/v1/catalog/${storefront()}/artists`, { ids: ids.join(","), views: RELEASE_VIEWS.join(",") }, { background }));
    return new Map((page.data ?? []).map((a) => [a.id, { name: a.attributes?.name, views: (a.views ?? {}) as ArtistViews }]));
  } catch (err) {
    if (ids.length === 1) {
      console.warn("[orchard] release check failed for artist", ids[0], err);
      return new Map();
    }
    const half = Math.ceil(ids.length / 2);
    const [a, b] = [await artistPages(ids.slice(0, half), background), await artistPages(ids.slice(half), background)];
    return new Map([...a, ...b]);
  }
}

/** Lists cut short while everything on them is still recent (a very busy month): get the rest. */
async function completeViews(views: ArtistViews, since: string, background: boolean): Promise<void> {
  for (const name of RELEASE_VIEWS) {
    if (name === "top-songs" || name === "latest-release") continue;
    for (let i = 0; i < 5 && needsMore(views[name], since); i++) {
      const view = views[name]!;
      try {
        const at = splitNext(view.next!);
        const page = await withRetry(() => api(at.path, at.params, { background }));
        views[name] = { data: [...(view.data ?? []), ...(page.data ?? [])], next: page.next };
      } catch (err) {
        console.warn("[orchard] couldn't load the rest of an artist's", name, err);
        break;
      }
    }
  }
}

async function albumTracks(ids: string[], background: boolean): Promise<Map<string, Resource[]>> {
  const out = new Map<string, Resource[]>();
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const page = await withRetry(() => api(`/v1/catalog/${storefront()}/albums`, { ids: ids.slice(i, i + 50).join(",") }, { background }));
      for (const al of page.data ?? []) out.set(al.id, al.relationships?.tracks?.data ?? []);
    } catch (err) {
      console.warn("[orchard] couldn't look inside new albums", err);
    }
  }
  return out;
}

const toRelease = (r: Resource, artist: Watched, tracks?: Resource[]): Release => {
  const at = r.attributes ?? {};
  const isSong = r.type === "songs";
  return {
    id: r.id,
    ...(isSong ? { isSong } : {}),
    name: at.name ?? "",
    artistName: at.artistName ?? artist.name,
    artistId: artist.id,
    releaseDate: at.releaseDate ?? "",
    artwork: at.artwork?.url,
    isSingle: at.isSingle,
    trackCount: isSong ? 1 : at.trackCount,
    foundAt: Date.now(),
    tracks: isSong ? [{ id: r.id, name: at.name ?? "" }] : tracks?.map((t) => ({ id: t.id, name: t.attributes?.name ?? "" })),
  };
};

/** Everything new by these artists that isn't on the list (or removed from it) already. */
async function collect(artists: Watched[], range: Range, guests: boolean, playlist: Resource[], background: boolean, onProgress: (done: number) => void): Promise<{ found: Release[]; missed: number }> {
  const finds: { artist: Watched; f: Finds }[] = [];
  let done = 0;
  let missed = 0;
  let next = 0;
  const worker = async () => {
    while (next < artists.length) {
      const group = artists.slice(next, (next += BATCH));
      const pages = await artistPages(group.map((a) => a.id), background);
      for (const { id, name } of group) {
        const page = pages.get(id);
        if (!page) missed++;
        else {
          const views = page.views;
          const artist = { id, name: page.name ?? name }; // (Apple's spelling, as on its songs)
          await completeViews(views, range.since, background);
          finds.push({ artist, f: findNew(views, artist.name, range, guests) });
        }
      }
      onProgress((done += group.length));
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const { results, dismissed } = releasesStore.get();
  const listed = [...results, ...dismissed];
  const ids = new Set(listed.map((r) => r.id));
  const keys = new Set(listed.map(releaseKey));
  const known = new KnownSongs();
  for (const r of listed) for (const t of r.tracks ?? []) known.add({ ...t, artistName: r.artistName });

  // Whole releases first (the explicit version, where there are two).
  const albums: { r: Resource; artist: Watched }[] = [];
  const explicit = (r: Resource) => (r.attributes?.contentRating === "explicit" ? 0 : 1);
  const all = finds.flatMap(({ artist, f }) => f.albums.map((r) => ({ r, artist }))).sort((a, b) => explicit(a.r) - explicit(b.r));
  for (const x of all) {
    const key = releaseKey(toRelease(x.r, x.artist));
    if (ids.has(x.r.id) || keys.has(key)) continue;
    ids.add(x.r.id);
    keys.add(key);
    albums.push(x);
  }
  const inside = finds.flatMap(({ f }) => f.inside.map((r) => r.id));
  const tracks = await albumTracks([...new Set([...albums.map((x) => x.r.id), ...inside])], background);
  const found = albums.map(({ r, artist }) => toRelease(r, artist, tracks.get(r.id)));
  for (const { r } of albums) for (const t of tracks.get(r.id) ?? []) known.add({ id: t.id, name: t.attributes?.name ?? "", artistName: t.attributes?.artistName ?? "" });

  // Then single songs that none of those have, and that you don't have yet.
  const have = indexPlaylist(playlist);
  for (const { artist, f } of finds) {
    for (const s of [...f.inside.flatMap((al) => newSongsOn(tracks.get(al.id) ?? [], artist.name, range)), ...f.songs]) {
      const r = toRelease(s, artist);
      if (ids.has(r.id) || known.has(r) || addedCount(r, have)) continue;
      known.add(r);
      found.push(r);
    }
  }
  return { found, missed };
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
  const phase = (text: string, done = 0, total = 0) => releasesStore.set({ progress: { done, total, phase: text } });
  releasesStore.set({ running: true });
  phase("Reading your playlist…");
  try {
    const playlist = await revalidate("playlist", config.playlistId, { background: !manual });
    const artists = topArtists(playlist.tracks, config.minSongs);
    releasesStore.set({ artistCount: artists.length });
    phase("Matching artists…", 0, artists.length);
    const ids = await resolveArtists(artists, (d) => phase("Matching artists…", d, artists.length));

    const watched = new Map<string, Watched>();
    for (const a of artists) {
      const id = ids.get(a.key);
      if (id && !watched.has(id)) watched.set(id, { id, name: a.name });
    }
    const now = Date.now();
    const range = { since: isoDay(new Date(now - lookBackDays(lastRun, now) * 86_400_000)), today: isoDay(new Date(now)) };
    phase("Checking artists…", 0, watched.size);
    const { found, missed } = await collect([...watched.values()], range, config.guests, playlist.tracks, !manual, (d) => phase("Checking artists…", d, watched.size));
    if (watched.size && missed > watched.size / 5) throw new Error(`Apple Music didn't answer for ${missed} of ${watched.size} artists`);

    // Merge with earlier results (keep the original "found" time). Nothing
    // expires: releases stay until you remove them, up to MAX_KEEP.
    let prev = releasesStore.get().results;
    // One-time cleanup after artist matching improved: drop releases from
    // artists that only matched by name (e.g. LISA instead of LiSA).
    if (loadSetting<number>("releases.resolver", 1) < RESOLVER_VERSION) {
      prev = prev.filter((r) => watched.has(r.artistId));
      saveSetting("releases.resolver", RESOLVER_VERSION);
    }
    // (Something may have been removed while this was running.)
    const gone = new Set(releasesStore.get().dismissed.map((r) => r.id));
    const byId = new Map(prev.map((r) => [r.id, r]));
    const fresh = found.filter((r) => !byId.has(r.id) && !gone.has(r.id));
    for (const r of fresh) byId.set(r.id, r);
    // An album that's now out takes the place of its songs listed earlier.
    const onAlbums = new Set(fresh.filter((r) => !r.isSong).flatMap((r) => r.tracks?.map((t) => t.id) ?? []));
    const results = sortReleases([...byId.values()].filter((r) => !r.isSong || !onAlbums.has(r.id))).slice(0, MAX_KEEP);
    await save({ results });
    const ranAt = Date.now();
    saveSetting("releases.lastRun", ranAt);
    releasesStore.set({ lastRun: ranAt });
    await fillTracks();
    console.info(`[orchard] new releases: checked ${watched.size} artists in ${Math.round((ranAt - now) / 1000)} s, ${fresh.length} new${missed ? `, no answer for ${missed}` : ""}`);
    if (fresh.length) notify(`${fresh.length} new release${fresh.length === 1 ? "" : "s"} from your artists`, 5000);
    else if (manual) notify("Nothing new from your artists.", 4000);
  } catch (err) {
    console.error("[orchard] release scan failed", err);
    if (manual) notify(`New-release check failed: ${err instanceof Error ? err.message : String(err)}`, 8000);
  } finally {
    releasesStore.set({ running: false, progress: { done: 0, total: 0, phase: "" } });
  }
}

/** Load saved results now; look every 15 minutes whether a check is due (a failed one is repeated then). */
let scheduled = false;
export function startReleaseSchedule(): void {
  if (scheduled) return;
  scheduled = true;
  void loadResults();
  const check = () => {
    const { config, lastRun } = releasesStore.get();
    if (config.playlistId && scanDue(lastRun, Date.now(), config.everyHours)) void runReleaseScan();
  };
  setTimeout(check, 20_000);
  setInterval(check, 15 * 60_000);
}
