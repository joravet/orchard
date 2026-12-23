/**
 * The library's Artists page. Library artists have no picture of their own:
 * it comes from the Apple Music artist they're matched to. The last list is
 * shown at once (IndexedDB) and refreshed in the background.
 */
import { catalogArtists, libraryArtists } from "../musickit/library";
import type { Resource } from "../musickit/types";
import { cacheGet, cacheSet } from "../lib/cache";
import { createStore } from "./store";

const CACHE_KEY = "library.artists.v1"; // ("library." = cleared by Reload library data)
const MIN_AGE_MS = 10 * 60_000;

type ArtistsState = { items: Resource[]; loaded: boolean; refreshing: boolean; error: unknown };
export const artistsStore = createStore<ArtistsState>({ items: [], loaded: false, refreshing: false, error: null });

let lastLoad = 0;

/** Keep only what the page shows, with the matched artist's picture on the artist itself. */
function slim(a: Resource): Resource {
  const match = a.relationships?.catalog?.data?.[0];
  const url = match?.attributes?.artwork?.url ?? a.attributes?.artwork?.url;
  return {
    id: a.id,
    type: a.type,
    attributes: { name: a.attributes?.name, artwork: url ? { url } : undefined },
    relationships: match ? { catalog: { data: [{ id: match.id, type: match.type }] } } : undefined,
  };
}

/** Pictures for matched artists that came without one (Apple sometimes sends only their ids). */
async function fillPictures(items: Resource[]): Promise<Resource[]> {
  const missing = [...new Set(items.filter((a) => !a.attributes?.artwork).map((a) => a.relationships?.catalog?.data?.[0]?.id).filter((id): id is string => !!id))];
  if (!missing.length) return items;
  const urls = new Map<string, string>();
  for (const a of await catalogArtists(missing)) if (a.attributes?.artwork?.url) urls.set(a.id, a.attributes.artwork.url);
  return items.map((a) => {
    const url = !a.attributes?.artwork && urls.get(a.relationships?.catalog?.data?.[0]?.id ?? "");
    return url ? { ...a, attributes: { ...a.attributes, artwork: { url } } } : a;
  });
}

export async function loadArtists(force = false): Promise<void> {
  const cur = artistsStore.get();
  if (cur.refreshing || (!force && cur.loaded && !cur.error && Date.now() - lastLoad < MIN_AGE_MS)) return;
  artistsStore.set({ refreshing: true, error: null });
  if (!cur.items.length) {
    const cached = await cacheGet<Resource[]>(CACHE_KEY);
    if (cached?.length) artistsStore.set({ items: cached, loaded: true });
  }
  const hadCopy = artistsStore.get().loaded;
  try {
    // First load: show artists as they arrive. Later ones swap in when complete.
    const all = (await libraryArtists(hadCopy ? undefined : (soFar) => artistsStore.set({ items: soFar.map(slim) }))).map(slim);
    artistsStore.set({ items: all, loaded: true });
    const items = await fillPictures(all);
    artistsStore.set({ items, refreshing: false });
    lastLoad = Date.now();
    void cacheSet(CACHE_KEY, items);
  } catch (error) {
    console.warn("[orchard] couldn't load your artists", error);
    artistsStore.set({ refreshing: false, error });
  }
}
