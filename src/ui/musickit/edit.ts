/**
 * Library / playlist edits and per-song actions, via the same Apple Music API
 * (amp-api.music.apple.com) the web player uses.
 *
 * Removing a song from a playlist is done by the song's id, never by its
 * position, so it works no matter how the list is sorted or filtered.
 */
import { api, checkApi, mk, storefront } from "./bridge";
import type { MusicKitInstance, Resource } from "./types";
import { catalogIdOf, libraryIdOf } from "../lib/ids";

type Tokens = { developerToken?: string; musicUserToken?: string };

export type RequestOptions = { params?: Record<string, string>; body?: unknown };

/** Authenticated request. Uses MusicKit's tokens with fetch; falls back to MusicKit's own client. */
export async function request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T | undefined> {
  const m = mk() as MusicKitInstance & Tokens;
  const dev = m.developerToken;
  const user = m.musicUserToken;
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);

  if (dev && user && typeof fetch === "function") {
    const url = new URL(path, "https://amp-api.music.apple.com");
    for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${dev}`,
        "media-user-token": user,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw Object.assign(new Error(`${method} ${url.pathname} failed: ${res.status} ${text.slice(0, 200)}`), {
        status: res.status,
      });
    }
    const text = res.status === 204 ? "" : await res.text();
    return text ? (JSON.parse(text) as T) : undefined;
  }

  const res = checkApi(await m.api.music(path, opts.params ?? {}, { fetchOptions: { method, body } }), path);
  return res?.data as T | undefined;
}

export { catalogIdOf, libraryIdOf } from "../lib/ids";

/** Resource reference for adding a song to a playlist. */
function trackRef(t: Resource): { id: string; type: string } {
  const lib = libraryIdOf(t);
  if (lib) return { id: lib, type: "library-songs" };
  const cat = catalogIdOf(t);
  if (cat) return { id: cat, type: "songs" };
  return { id: t.id, type: t.type };
}

// ---------------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------------

export async function addTracksToPlaylist(playlistId: string, tracks: Resource[]): Promise<void> {
  await request("POST", `/v1/me/library/playlists/${playlistId}/tracks`, {
    body: { data: tracks.map(trackRef) },
  });
}

/**
 * Replaces a library playlist's songs with this exact list, in this order
 * (how the Apple Music web player saves a reordered playlist). Entries must be
 * library ids. Used for drag-to-reorder.
 */
export async function replacePlaylistTracks(playlistId: string, entries: { id: string; type: string }[]): Promise<void> {
  await request("PUT", `/v1/me/library/playlists/${playlistId}/tracks`, { body: { data: entries } });
}

/**
 * Removes a song (every occurrence) from a library playlist. `entryId` and
 * `entryType` are the song's id/type *inside that playlist* (library-songs).
 */
export async function removeTrackFromPlaylist(playlistId: string, entryId: string, entryType = "library-songs"): Promise<void> {
  const path = `/v1/me/library/playlists/${playlistId}/tracks`;
  const params = { [`ids[${entryType}]`]: entryId };
  try {
    await request("DELETE", path, { params: { ...params, mode: "all" } });
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 400 && status !== 422) throw err;
    await request("DELETE", path, { params }); // older API variants reject `mode`
  }
}

/** Deletes a library playlist (the same call the Apple Music web player makes). */
export async function deleteLibraryPlaylist(playlistId: string): Promise<void> {
  await request("DELETE", `/v1/me/library/playlists/${playlistId}`);
}

export async function createPlaylist(name: string, tracks: Resource[] = []): Promise<Resource | undefined> {
  const res = await request<{ data?: Resource[] }>("POST", "/v1/me/library/playlists", {
    body: {
      attributes: { name, description: "" },
      relationships: tracks.length ? { tracks: { data: tracks.map(trackRef) } } : undefined,
    },
  });
  return res?.data?.[0];
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export async function removeFromLibrary(t: Resource): Promise<void> {
  const id = libraryIdOf(t);
  if (!id) throw new Error("This song isn't in your library.");
  await request("DELETE", `/v1/me/library/songs/${id}`);
}

// ---------------------------------------------------------------------------
// Ratings (Love / Dislike)
// ---------------------------------------------------------------------------

export type Rating = 1 | -1 | 0;

function ratingPath(t: Resource): string | undefined {
  const cat = catalogIdOf(t);
  if (cat) return `/v1/me/ratings/songs/${cat}`;
  const lib = libraryIdOf(t);
  return lib ? `/v1/me/ratings/library-songs/${lib}` : undefined;
}

export async function getRating(t: Resource): Promise<Rating> {
  const path = ratingPath(t);
  if (!path) return 0;
  try {
    const res = await request<{ data?: { attributes?: { value?: number } }[] }>("GET", path);
    const v = res?.data?.[0]?.attributes?.value;
    return v === 1 ? 1 : v === -1 ? -1 : 0;
  } catch {
    return 0; // 404 = no rating
  }
}

export async function setRating(t: Resource, value: Rating): Promise<void> {
  const path = ratingPath(t);
  if (!path) throw new Error("Can't rate this song.");
  if (value === 0) await request("DELETE", path);
  else await request("PUT", path, { body: { type: "rating", attributes: { value } } });
}

// ---------------------------------------------------------------------------
// Lookups for "Go to …"
// ---------------------------------------------------------------------------

export async function catalogSong(t: Resource): Promise<Resource | undefined> {
  const id = catalogIdOf(t);
  if (!id) return undefined;
  const page = await api(`/v1/catalog/${storefront()}/songs/${id}`, { include: "albums,artists" });
  return page.data?.[0];
}

async function libraryRelation(t: Resource, rel: "albums" | "artists"): Promise<Resource | undefined> {
  const id = libraryIdOf(t);
  if (!id) return undefined;
  const page = await api(`/v1/me/library/songs/${id}/${rel}`);
  return page.data?.[0];
}

export async function albumOf(t: Resource): Promise<Resource | undefined> {
  const rel = t.relationships?.albums?.data?.[0];
  if (rel) return rel;
  const song = await catalogSong(t).catch(() => undefined);
  return song?.relationships?.albums?.data?.[0] ?? (await libraryRelation(t, "albums").catch(() => undefined));
}

export async function artistOf(t: Resource): Promise<Resource | undefined> {
  const rel = t.relationships?.artists?.data?.[0];
  if (rel) return rel;
  const song = await catalogSong(t).catch(() => undefined);
  return song?.relationships?.artists?.data?.[0] ?? (await libraryRelation(t, "artists").catch(() => undefined));
}

/**
 * Every artist on a song (features included). Apple's catalog lists them all;
 * library-only songs fall back to their library artists.
 */
export async function artistsOf(t: Resource): Promise<Resource[]> {
  const song = await catalogSong(t).catch(() => undefined);
  const fromCatalog = song?.relationships?.artists?.data ?? [];
  if (fromCatalog.length) return fromCatalog;
  const id = libraryIdOf(t);
  if (id) {
    try {
      const page = await api(`/v1/me/library/songs/${id}/artists`);
      if (page.data?.length) return page.data;
    } catch {
      /* fall through */
    }
  }
  return t.relationships?.artists?.data ?? [];
}

export function shareUrl(t: Resource): string | undefined {
  if (t.attributes?.url) return t.attributes.url;
  const id = catalogIdOf(t);
  return id ? `https://music.apple.com/${storefront()}/song/${id}` : undefined;
}
