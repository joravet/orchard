/**
 * The Apple Music catalog: everything on Apple Music, not just your library.
 * Search, suggestions, artist pages and "Add to Library".
 */
import { api, storefront } from "./bridge";
import { request } from "./edit";
import { fetchAllFast } from "../lib/paging";
import type { Resource } from "./types";

// --- Search -------------------------------------------------------------------

export type CatalogSearch = {
  top: Resource[];
  songs: Resource[];
  albums: Resource[];
  artists: Resource[];
  playlists: Resource[];
  librarySongs: Resource[];
  libraryPlaylists: Resource[];
};

const TYPES = "artists,songs,albums,playlists";

export async function searchAll(term: string): Promise<CatalogSearch> {
  const [catalog, library] = await Promise.allSettled([
    api(`/v1/catalog/${storefront()}/search`, { term, types: TYPES, limit: 25, with: "topResults" }).catch(() =>
      // Older storefronts / API variants may reject `with`.
      api(`/v1/catalog/${storefront()}/search`, { term, types: TYPES, limit: 25 })
    ),
    api("/v1/me/library/search", { term, types: "library-songs,library-playlists", limit: 10 }),
  ]);
  const c = catalog.status === "fulfilled" ? catalog.value.results ?? {} : {};
  const l = library.status === "fulfilled" ? library.value.results ?? {} : {};
  if (catalog.status === "rejected") console.warn("[orchard] catalog search failed", catalog.reason);
  const songs = c.songs?.data ?? [];
  const albums = c.albums?.data ?? [];
  const artists = c.artists?.data ?? [];
  const playlists = c.playlists?.data ?? [];
  const top = c.top?.data?.length
    ? c.top.data
    : [artists[0], songs[0], albums[0], songs[1], playlists[0], albums[1]].filter((x): x is Resource => !!x);
  return {
    top,
    songs,
    albums,
    artists,
    playlists,
    librarySongs: l["library-songs"]?.data ?? [],
    libraryPlaylists: l["library-playlists"]?.data ?? [],
  };
}

/** Quick results for the search dropdown (Cider-style). */
export async function suggestions(term: string): Promise<Resource[]> {
  const page = await api(`/v1/catalog/${storefront()}/search`, { term, types: TYPES, limit: 6, with: "topResults" }).catch(() =>
    api(`/v1/catalog/${storefront()}/search`, { term, types: TYPES, limit: 6 })
  );
  const r = page.results ?? {};
  const top = r.top?.data ?? [];
  const seen = new Set(top.map((x) => `${x.type}:${x.id}`));
  // Top results first, then fill with the best of each type.
  const fill = [r.artists?.data?.[0], ...(r.songs?.data ?? []).slice(0, 5), ...(r.albums?.data ?? []).slice(0, 3), ...(r.playlists?.data ?? []).slice(0, 2)];
  for (const x of fill) {
    if (x && !seen.has(`${x.type}:${x.id}`)) {
      top.push(x);
      seen.add(`${x.type}:${x.id}`);
    }
  }
  return top.slice(0, 12);
}

// --- Artists --------------------------------------------------------------------

export const ARTIST_VIEWS = [
  "latest-release",
  "top-songs",
  "full-albums",
  "singles",
  "live-albums",
  "compilation-albums",
  "appears-on-albums",
  "featured-playlists",
  "similar-artists",
] as const;

export const VIEW_TITLES: Record<string, string> = {
  "latest-release": "Latest Release",
  "top-songs": "Top Songs",
  "full-albums": "Albums",
  singles: "Singles & EPs",
  "live-albums": "Live Albums",
  "compilation-albums": "Compilations",
  "appears-on-albums": "Appears On",
  "featured-playlists": "Playlists",
  "similar-artists": "Similar Artists",
};

export type ArtistPage = {
  meta: Resource;
  views: Record<string, Resource[]>;
  /** Views that have more items than shown (for "See All"). */
  more: Set<string>;
};

export async function getCatalogArtist(id: string): Promise<ArtistPage> {
  const base = `/v1/catalog/${storefront()}/artists/${id}`;
  let page;
  try {
    page = await api(base, { views: ARTIST_VIEWS.join(","), extend: "artistBio,bornOrFormed,origin,editorialArtwork" });
  } catch (err) {
    console.warn("[orchard] full artist request failed, retrying simpler", err);
    page = await api(base, { views: "top-songs,full-albums,singles,similar-artists" });
  }
  const meta = page.data?.[0] ?? { id, type: "artists" };
  const views: Record<string, Resource[]> = {};
  const more = new Set<string>();
  for (const [name, view] of Object.entries(meta.views ?? {})) {
    if (!view?.data?.length) continue;
    views[name] = view.data;
    if (view.next) more.add(name);
  }
  // Fallbacks when views aren't returned.
  if (!views["full-albums"] && meta.relationships?.albums?.data?.length) views["full-albums"] = meta.relationships.albums.data;
  return { meta, views, more };
}

/** Every item of one artist view (the "See All" page). */
export async function getArtistView(id: string, view: string): Promise<Resource[]> {
  const path = `/v1/catalog/${storefront()}/artists/${id}/view/${view}`;
  const get = (limit: number) => fetchAllFast((p, q) => api(p, q), path, {}, { limit, concurrency: 4 });
  try {
    return await get(100);
  } catch {
    return await get(25); // some views cap the page size
  }
}

/** Library artist ("r.…") -> its Apple Music catalog artist, if matched. */
export async function catalogArtistFor(libraryArtistId: string): Promise<string | undefined> {
  try {
    const page = await api(`/v1/me/library/artists/${libraryArtistId}/catalog`);
    return page.data?.[0]?.id;
  } catch {
    return undefined;
  }
}

// --- Library membership of catalog items ----------------------------------------------

/** Adds catalog songs/albums/playlists to your library. */
export async function addToLibrary(kind: "songs" | "albums" | "playlists", ids: string[]): Promise<void> {
  await request("POST", "/v1/me/library", { params: { [`ids[${kind}]`]: ids.join(",") } });
}

/** The library copy of a catalog album/playlist, if you've added it. */
export async function libraryIdFor(kind: "albums" | "playlists", meta: Resource): Promise<string | undefined> {
  const known = meta.relationships?.library?.data?.[0]?.id;
  if (known) return known;
  const page = await api(`/v1/catalog/${storefront()}/${kind}/${meta.id}`, { relate: "library" });
  return page.data?.[0]?.relationships?.library?.data?.[0]?.id;
}

/** Removes an album (and its songs) or a saved playlist from your library. */
export async function removeContainerFromLibrary(kind: "albums" | "playlists", libraryId: string): Promise<void> {
  await request("DELETE", `/v1/me/library/${kind}/${libraryId}`);
}

/** Whether a catalog album/playlist is in your library (null = unknown). */
export function inLibrary(meta: Resource | undefined): boolean | null {
  const rel = meta?.relationships?.library;
  if (!rel) return null;
  return (rel.data?.length ?? 0) > 0;
}

// --- Charts (Apple Music's "what's hot") ------------------------------------------------------

export type Charts = { albums: Resource[]; songs: Resource[]; playlists: Resource[] };

export async function topCharts(): Promise<Charts> {
  const page = await api(`/v1/catalog/${storefront()}/charts`, { types: "albums,songs,playlists", limit: 20 });
  const results = (page.results ?? {}) as unknown as Record<string, { data?: Resource[] }[] | undefined>;
  const first = (k: string) => results[k]?.[0]?.data ?? [];
  return { albums: first("albums"), songs: first("songs"), playlists: first("playlists") };
}
