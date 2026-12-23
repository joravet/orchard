/**
 * Typed-ish wrappers around the Apple Music API endpoints Orchard uses.
 * Library ids: playlists "p.", albums "l.", artists "r.", songs "i.".
 * Catalog ids: playlists "pl.", numeric for albums/artists/songs.
 */
import { api, fetchAll, fetchPage, storefront } from "./bridge";
import { IncompleteError, fetchAllFast, isNotFound, withRetry } from "../lib/paging";
import type { Resource } from "./types";

export const isLibraryId = (id: string) => /^(p|l|r|i)\./.test(id);

export type Collection = { meta: Resource; tracks: Resource[] };

// --- Home -------------------------------------------------------------------

export async function recentlyPlayed(): Promise<Resource[]> {
  const page = await api("/v1/me/recent/played", { limit: 10 });
  return page.data ?? [];
}

export async function recentlyAdded(): Promise<Resource[]> {
  // This endpoint pages in 10s.
  return fetchAll("/v1/me/library/recently-added", { limit: 10 }, { max: 30 });
}

// --- Library lists ------------------------------------------------------------

export function libraryPlaylists(): Promise<Resource[]> {
  return fetchAll("/v1/me/library/playlists");
}

export function librarySongsPage(offset: number) {
  return fetchPage("/v1/me/library/songs", offset, { include: "albums" });
}

export function allLibrarySongs(onPage?: (soFar: Resource[]) => void): Promise<Resource[]> {
  return fetchAllFast((path, params) => api(path, params), "/v1/me/library/songs", {}, { onProgress: onPage });
}

export function libraryAlbumsPage(offset: number) {
  return fetchPage("/v1/me/library/albums", offset);
}

/** Every library artist, with the Apple Music artist each is matched to (that's where the picture is). */
export function libraryArtists(onProgress?: (soFar: Resource[]) => void): Promise<Resource[]> {
  return fetchAllFast((path, params) => api(path, params), "/v1/me/library/artists", { include: "catalog" }, { onProgress, concurrency: 4 });
}

/** Catalog artists by id, 25 per request (Apple's limit); a refused batch is skipped. */
export async function catalogArtists(ids: string[]): Promise<Resource[]> {
  const batches = Array.from({ length: Math.ceil(ids.length / 25) }, (_, i) => ids.slice(i * 25, (i + 1) * 25));
  const pages = await Promise.all(batches.map((b) => api(`/v1/catalog/${storefront()}/artists`, { ids: b.join(",") }, { background: true }).catch(() => ({ data: [] as Resource[] }))));
  return pages.flatMap((p) => p.data ?? []);
}

// --- Collections --------------------------------------------------------------

export type CollectionKind = "playlist" | "album";

function collectionBase(kind: CollectionKind, id: string): string {
  const lib = isLibraryId(id);
  if (kind === "playlist") return lib ? `/v1/me/library/playlists/${id}` : `/v1/catalog/${storefront()}/playlists/${id}`;
  return lib ? `/v1/me/library/albums/${id}` : `/v1/catalog/${storefront()}/albums/${id}`;
}

export async function getCollectionMeta(kind: CollectionKind, id: string, background = false): Promise<Resource> {
  const base = collectionBase(kind, id);
  let page;
  if (isLibraryId(id)) {
    page = await withRetry(() => api(base, {}, { background }));
  } else {
    // Catalog items: also ask whether it's already in your library.
    page = await api(base, { relate: "library" }).catch(() => withRetry(() => api(base)));
  }
  return page.data?.[0] ?? { id, type: kind === "playlist" ? "playlists" : "albums" };
}

/** All tracks, fetched in parallel pages. `onProgress` gets the list as it grows. */
export async function getCollectionTracks(
  kind: CollectionKind,
  id: string,
  onProgress?: (soFar: Resource[], total?: number) => void,
  background = false
): Promise<Resource[]> {
  const load = (concurrency: number) =>
    fetchAllFast((path, params) => api(path, params, { background }), `${collectionBase(kind, id)}/tracks`, {}, { onProgress, concurrency });
  try {
    // Background loads (the membership index) take it slower so they never crowd out what you're looking at.
    try {
      return await load(background ? 2 : 8);
    } catch (err) {
      // Came up short of Apple's own total: one more, slower try before giving up.
      if (!(err instanceof IncompleteError)) throw err;
      console.warn(`[orchard] ${kind} ${id}: ${err.message}; trying again more slowly`);
      await new Promise((r) => setTimeout(r, 2000));
      return await load(2);
    }
  } catch (err) {
    // Empty library playlists return 404 on /tracks.
    if (isNotFound(err)) return [];
    throw err;
  }
}

export async function getPlaylist(id: string, onProgress?: (soFar: Resource[]) => void): Promise<Collection> {
  const [meta, tracks] = await Promise.all([getCollectionMeta("playlist", id), getCollectionTracks("playlist", id, onProgress)]);
  return { meta, tracks };
}

export async function getAlbum(id: string): Promise<Collection> {
  const [meta, tracks] = await Promise.all([getCollectionMeta("album", id), getCollectionTracks("album", id)]);
  return { meta, tracks };
}

export type ArtistPage = { meta: Resource; topSongs: Resource[]; albums: Resource[] };

export async function getArtist(id: string): Promise<ArtistPage> {
  if (isLibraryId(id)) {
    const metaPage = await api(`/v1/me/library/artists/${id}`);
    const albums = await fetchAll(`/v1/me/library/artists/${id}/albums`);
    return { meta: metaPage.data?.[0] ?? { id, type: "library-artists" }, topSongs: [], albums };
  }
  const page = await api(`/v1/catalog/${storefront()}/artists/${id}`, {
    views: "top-songs,full-albums",
    extend: "artistBio",
  });
  const meta = page.data?.[0] ?? { id, type: "artists" };
  return {
    meta,
    topSongs: meta.views?.["top-songs"]?.data ?? [],
    albums: meta.views?.["full-albums"]?.data ?? meta.relationships?.albums?.data ?? [],
  };
}

// --- Search ---------------------------------------------------------------------

export type SearchResults = {
  songs: Resource[];
  albums: Resource[];
  artists: Resource[];
  playlists: Resource[];
  librarySongs: Resource[];
  libraryPlaylists: Resource[];
};

export async function search(term: string): Promise<SearchResults> {
  const [catalog, library] = await Promise.allSettled([
    api(`/v1/catalog/${storefront()}/search`, { term, types: "songs,albums,artists,playlists", limit: 12 }),
    api("/v1/me/library/search", { term, types: "library-songs,library-playlists", limit: 10 }),
  ]);
  const c = catalog.status === "fulfilled" ? catalog.value.results ?? {} : {};
  const l = library.status === "fulfilled" ? library.value.results ?? {} : {};
  return {
    songs: c.songs?.data ?? [],
    albums: c.albums?.data ?? [],
    artists: c.artists?.data ?? [],
    playlists: c.playlists?.data ?? [],
    librarySongs: l["library-songs"]?.data ?? [],
    libraryPlaylists: l["library-playlists"]?.data ?? [],
  };
}
