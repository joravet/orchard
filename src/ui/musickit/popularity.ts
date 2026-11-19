/**
 * "Popular" dots on album tracks, like Apple Music and Cider.
 *
 * Apple's own web player asks for the album with `meta[albums:tracks]=popularity`,
 * which adds a 0-1 popularity score to each track. Tracks scoring 0.7 or more
 * get a dot. If Apple doesn't return scores for an album, fall back to the
 * artist's top songs on Apple Music.
 */
import { api, storefront } from "./bridge";
import type { Resource } from "./types";
import { isLibraryId } from "./library";

export const POPULAR_THRESHOLD = 0.7;
const cache = new Map<string, Promise<Set<string>>>();

const catalogIdOf = (t: Resource): string | undefined => {
  const pp = t.attributes?.playParams;
  if (pp?.catalogId) return pp.catalogId;
  if (!isLibraryId(t.id)) return t.id;
  return undefined;
};

/** Catalog id of the album (library albums point to it through their songs). */
async function catalogAlbumId(album: Resource, tracks: Resource[]): Promise<string | undefined> {
  if (!isLibraryId(album.id)) return album.id;
  const pp = album.attributes?.playParams as { catalogId?: string } | undefined;
  if (pp?.catalogId) return pp.catalogId;
  const songId = tracks.map(catalogIdOf).find(Boolean);
  if (!songId) return undefined;
  const page = await api(`/v1/catalog/${storefront()}/songs/${songId}`, { include: "albums" });
  return page.data?.[0]?.relationships?.albums?.data?.[0]?.id;
}

async function compute(album: Resource, tracks: Resource[]): Promise<Set<string>> {
  const popular = new Set<string>();
  const albumId = await catalogAlbumId(album, tracks);
  if (!albumId) return popular;
  const page = await api(`/v1/catalog/${storefront()}/albums/${albumId}`, { "meta[albums:tracks]": "popularity" });
  const albumRes = page.data?.[0];
  const catTracks = (albumRes?.relationships?.tracks?.data ?? []) as (Resource & { meta?: { popularity?: number } })[];
  const scored = catTracks.filter((t) => typeof t.meta?.popularity === "number");
  if (scored.length) {
    for (const t of scored) if ((t.meta!.popularity as number) >= POPULAR_THRESHOLD) popular.add(t.id);
    return popular;
  }
  // No scores: use the artist's top songs that are on this album.
  const artistId = albumRes?.relationships?.artists?.data?.[0]?.id;
  if (!artistId) return popular;
  const top = await api(`/v1/catalog/${storefront()}/artists/${artistId}/view/top-songs`, { limit: 30 }).catch(() => null);
  const onAlbum = new Set(catTracks.map((t) => t.id));
  for (const s of top?.data ?? []) if (onAlbum.has(s.id)) popular.add(s.id);
  return popular;
}

/** Catalog ids of the album's popular tracks (cached per album). */
export function albumPopularity(album: Resource, tracks: Resource[]): Promise<Set<string>> {
  let p = cache.get(album.id);
  if (!p) {
    p = compute(album, tracks).catch(() => new Set<string>());
    cache.set(album.id, p);
  }
  return p;
}

/** Is this row (catalog or library song) one of the popular ones? */
export const isPopular = (t: Resource, popular: Set<string> | undefined) => {
  if (!popular?.size) return false;
  const id = catalogIdOf(t);
  return !!id && popular.has(id);
};
