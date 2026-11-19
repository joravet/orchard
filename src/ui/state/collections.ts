/**
 * Playlist/album track lists with stale-while-revalidate caching, shared by
 * the playlist page, quick-play buttons and the playlist-membership index.
 *
 *   1. Show the cached copy instantly (memory, else IndexedDB).
 *   2. Check the playlist's lastModifiedDate (one request, or free when the
 *      caller already has it). Same as the cache -> done.
 *   3. Otherwise refetch tracks in parallel pages and publish the new list.
 *
 * Local edits (add/remove) are applied with `mutateCollection`, which updates
 * the cache and notifies every open view immediately.
 */
import { useCallback, useEffect, useState } from "react";
import { getCollectionMeta, getCollectionTracks, type CollectionKind } from "../musickit/library";
import type { Resource } from "../musickit/types";
import { cacheGet, cacheSet, slimTrack } from "../lib/cache";

export type Cached = { meta: Resource; tracks: Resource[]; savedAt: number };

const memory = new Map<string, Cached>();
const listeners = new Map<string, Set<(c: Cached) => void>>();
const inflight = new Map<string, Promise<Cached>>();

export const keyFor = (kind: CollectionKind, id: string) => `v1:${kind}:${id}`;

export const versionOf = (meta: Resource | undefined) =>
  (meta?.attributes as { lastModifiedDate?: string } | undefined)?.lastModifiedDate;

export async function readCache(kind: CollectionKind, id: string): Promise<Cached | undefined> {
  const key = keyFor(kind, id);
  const hit = memory.get(key);
  if (hit) return hit;
  const stored = await cacheGet<Cached>(key);
  if (stored) memory.set(key, stored);
  return stored;
}

function publish(kind: CollectionKind, id: string, value: Cached): void {
  const key = keyFor(kind, id);
  memory.set(key, value);
  void cacheSet(key, value);
  listeners.get(key)?.forEach((l) => l(value));
  collectionUpdated.forEach((l) => l(kind, id, value));
}

/** Global hook for the membership index. */
export const collectionUpdated = new Set<(kind: CollectionKind, id: string, value: Cached) => void>();

export function subscribeCollection(kind: CollectionKind, id: string, fn: (c: Cached) => void): () => void {
  const key = keyFor(kind, id);
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key)!.add(fn);
  return () => listeners.get(key)?.delete(fn);
}

/**
 * Make sure the cached copy is current. Concurrent calls share one load.
 * `knownMeta` skips the metadata request (e.g. from the library playlist list).
 */
export function revalidate(
  kind: CollectionKind,
  id: string,
  opts: { knownMeta?: Resource; force?: boolean; onProgress?: (soFar: Resource[], total?: number) => void } = {}
): Promise<Cached> {
  const key = keyFor(kind, id);
  const running = inflight.get(key);
  if (running && !opts.force) return running;

  const job = (async () => {
    const cached = await readCache(kind, id);
    const meta = opts.knownMeta ?? (await getCollectionMeta(kind, id));
    const v = versionOf(meta);
    if (!opts.force && cached && v && v === versionOf(cached.meta)) return cached;
    const tracks = await getCollectionTracks(kind, id, opts.onProgress);
    const value: Cached = { meta, tracks: tracks.map(slimTrack), savedAt: Date.now() };
    publish(kind, id, value);
    return value;
  })();
  inflight.set(key, job);
  job.finally(() => inflight.get(key) === job && inflight.delete(key)).catch(() => {});
  return job;
}

/**
 * Apply a local edit to a cached playlist (after a successful API call) and
 * then pick up its new lastModifiedDate, so we don't refetch 11k songs just
 * because we changed one.
 */
export async function mutateCollection(
  kind: CollectionKind,
  id: string,
  edit: (tracks: Resource[]) => Resource[]
): Promise<void> {
  const cached = await readCache(kind, id);
  if (!cached) return;
  publish(kind, id, { ...cached, tracks: edit(cached.tracks), savedAt: Date.now() });
  try {
    const meta = await getCollectionMeta(kind, id);
    const now = memory.get(keyFor(kind, id));
    if (now) publish(kind, id, { ...now, meta });
  } catch {
    /* next open will revalidate */
  }
}

/** Synchronous peek at the in-memory copy (no IndexedDB read). */
export function peekCollection(kind: CollectionKind, id: string): Cached | undefined {
  return memory.get(keyFor(kind, id));
}

// ---------------------------------------------------------------------------
// React hook
// ---------------------------------------------------------------------------

export type CollectionState = {
  meta?: Resource;
  tracks: Resource[];
  complete: boolean;
  refreshing: boolean;
  loaded: number;
  total?: number;
  error?: unknown;
};

const initial: CollectionState = { tracks: [], complete: false, refreshing: false, loaded: 0 };

export function useCollection(kind: CollectionKind, id: string): CollectionState & { refresh: () => void } {
  const [state, setState] = useState<CollectionState>(initial);
  const [force, setForce] = useState(0);

  useEffect(() => {
    let alive = true;
    const set = (patch: Partial<CollectionState>) => alive && setState((s) => ({ ...s, ...patch }));
    setState({ ...initial, refreshing: true });

    const unsubscribe = subscribeCollection(kind, id, (c) =>
      set({ meta: c.meta, tracks: c.tracks, complete: true, loaded: c.tracks.length })
    );

    (async () => {
      const cached = await readCache(kind, id);
      if (!alive) return;
      if (cached) set({ meta: cached.meta, tracks: cached.tracks, complete: true, loaded: cached.tracks.length });
      const result = await revalidate(kind, id, {
        force: force > 0,
        onProgress: (soFar, total) => {
          if (cached) set({ loaded: soFar.length, total });
          else set({ tracks: soFar, loaded: soFar.length, total });
        },
      });
      set({ meta: result.meta, tracks: result.tracks, complete: true, refreshing: false, loaded: result.tracks.length });
    })().catch((error: unknown) => {
      console.error("[orchard] collection load failed", error);
      set({ error, refreshing: false });
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [kind, id, force]);

  const refresh = useCallback(() => setForce((n) => n + 1), []);
  return { ...state, refresh };
}

/** For quick-play buttons: cached tracks if we have them, else a fast load. */
export async function getCollectionTracksCached(kind: CollectionKind, id: string): Promise<Resource[]> {
  const cached = await readCache(kind, id);
  if (cached) return cached.tracks;
  return (await revalidate(kind, id)).tracks;
}
