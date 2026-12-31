/**
 * Persistent cache (IndexedDB on the music.apple.com origin) so reopening a big
 * playlist is instant, even across app restarts. Tracks are slimmed to the
 * fields the UI uses to keep an 11k-song playlist to a few MB.
 */
import type { Resource } from "../musickit/types";

const DB_NAME = "orchard-cache";
const STORE = "collections";
const SCHEMA = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, SCHEMA);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => (dbPromise = null));
  }
  return dbPromise;
}

/** Like cacheGet, but a failed read throws: undefined really means "nothing saved". */
export async function cacheRead<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  try {
    return await cacheRead<T>(key);
  } catch (err) {
    console.warn("[orchard] cache read failed", err);
    return undefined;
  }
}

export async function cacheSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[orchard] cache write failed", err);
  }
}

export async function cacheClear(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}

/** Delete every entry whose key passes `test` (returns how many). */
export async function cacheDeleteWhere(test: (key: string) => boolean): Promise<number> {
  const db = await openDb();
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    let n = 0;
    const req = store.openKeyCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      if (typeof cur.key === "string" && test(cur.key)) {
        store.delete(cur.key);
        n++;
      }
      cur.continue();
    };
    tx.oncomplete = () => resolve(n);
    tx.onerror = () => reject(tx.error);
  });
}

/** Keeps only what Orchard renders/plays. */
export function slimTrack(r: Resource): Resource {
  const a = r.attributes ?? {};
  const rel = (name: string) => {
    const d = r.relationships?.[name]?.data;
    return d?.length ? { data: d.map((x) => ({ id: x.id, type: x.type })) } : undefined;
  };
  const albums = rel("albums");
  const artists = rel("artists");
  return {
    id: r.id,
    type: r.type,
    ...(r.type === "local-songs" ? { href: r.href } : null), // the file itself
    attributes: {
      name: a.name,
      artistName: a.artistName,
      albumName: a.albumName,
      artwork: a.artwork ? { url: a.artwork.url } : undefined,
      durationInMillis: a.durationInMillis,
      playParams: a.playParams,
      trackNumber: a.trackNumber,
      discNumber: a.discNumber,
      contentRating: a.contentRating,
      releaseDate: a.releaseDate,
      dateAdded: a.dateAdded,
    },
    relationships: albums || artists ? { albums, artists } : undefined,
  };
}
