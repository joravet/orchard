/**
 * Your library playlists + a background index of which playlists contain each
 * song (Apple's API has no "which playlists is this song in" endpoint).
 *
 * The index is built from the same cache the playlist pages use: cached
 * playlists are indexed instantly, and only playlists whose lastModifiedDate
 * changed are refetched. Edits made in Orchard update it immediately.
 */
import { api, fetchAll } from "../musickit/bridge";
import { addTracksToPlaylist, createPlaylist, removeFromLibrary, removeTrackFromPlaylist, replacePlaylistTracks } from "../musickit/edit";
import type { Resource } from "../musickit/types";
import { cacheGet, cacheSet, slimTrack } from "../lib/cache";
import { applyChanges, canDeleteById, type Change } from "../lib/cleanup";
import { moveIndices } from "../lib/sort";
import { MembershipIndex, libraryIdOf, sameSong, type Entry } from "../lib/ids";
import { collectionUpdated, mutateCollection, readCache, revalidate } from "./collections";
import { createStore, loadSetting, saveSetting } from "./store";

export const libraryStore = createStore({
  playlists: [] as Resource[],
  loaded: false,
  /** Why the playlist list couldn't be refreshed (the last good list stays shown). */
  error: null as string | null,
  refreshing: false,
  indexing: false,
  indexedCount: 0,
  /** Bumps whenever membership changes, so views re-render. */
  version: 0,
});

const index = new MembershipIndex();

let bumpTimer: ReturnType<typeof setTimeout> | undefined;
function bump(): void {
  clearTimeout(bumpTimer);
  bumpTimer = setTimeout(() => {
    const s = libraryStore.get();
    libraryStore.set({
      version: s.version + 1,
      indexedCount: s.playlists.filter((p) => index.isIndexed(p.id)).length,
    });
  }, 60);
}

collectionUpdated.add((kind, id, value) => {
  if (kind !== "playlist" || !isLibraryPlaylist(id)) return;
  index.setPlaylist(id, value.tracks);
  bump();
});

const isLibraryPlaylist = (id: string) => id.startsWith("p.");

export const canEdit = (p: Resource | undefined) =>
  !!p && isLibraryPlaylist(p.id) && (p.attributes as { canEdit?: boolean } | undefined)?.canEdit !== false;

const PLAYLISTS_KEY = "library.playlists.v1";
let shownSaved = false;

/**
 * Your library playlists. The last good list is saved (IndexedDB) and shown
 * right away, so a failed refresh never empties the sidebar; the error is
 * shown instead (with Apple's status, e.g. "Apple Music 403 Forbidden").
 */
export async function loadPlaylists(): Promise<Resource[]> {
  if (!shownSaved && !libraryStore.get().loaded) {
    shownSaved = true;
    const saved = await cacheGet<Resource[]>(PLAYLISTS_KEY);
    if (saved?.length && !libraryStore.get().loaded) libraryStore.set({ playlists: saved });
  }
  libraryStore.set({ refreshing: true });
  try {
    const playlists = await fetchAll("/v1/me/library/playlists");
    libraryStore.set({ playlists, loaded: true, error: null, refreshing: false });
    void cacheSet(PLAYLISTS_KEY, playlists);
    return playlists;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    console.error("[orchard] couldn't load your playlists:", why);
    libraryStore.set({ error: why, refreshing: false });
    throw err;
  }
}

let indexingStarted = false;

/** Builds the membership index in the background (safe to call repeatedly). */
export async function startIndexing(): Promise<void> {
  if (indexingStarted) return;
  indexingStarted = true;
  libraryStore.set({ indexing: true });
  try {
    // If the list can't be refreshed, index the saved one (shown in the sidebar); with none, try again next time.
    const playlists = libraryStore.get().loaded ? libraryStore.get().playlists : await loadPlaylists().catch(() => libraryStore.get().playlists);
    if (!playlists.length) indexingStarted = false;
    const editable = playlists.filter(canEdit);

    // 1) Whatever is cached is indexed right away.
    for (const p of editable) {
      const cached = await readCache("playlist", p.id);
      if (cached) index.setPlaylist(p.id, cached.tracks);
    }
    bump();

    // 2) Refresh anything stale, a couple of playlists at a time.
    let next = 0;
    const worker = async () => {
      while (next < editable.length) {
        const p = editable[next++];
        try {
          const c = await revalidate("playlist", p.id, { knownMeta: p, background: true });
          if (!index.isIndexed(p.id)) {
            index.setPlaylist(p.id, c.tracks);
            bump();
          }
        } catch (err) {
          console.warn("[orchard] couldn't index playlist", p.attributes?.name, err);
        }
      }
    };
    await Promise.all([worker(), worker()]);
  } finally {
    libraryStore.set({ indexing: false });
    bump();
  }
}

export function isIndexed(playlistId: string): boolean {
  return index.isIndexed(playlistId);
}

export function playlistsContaining(track: Resource): Map<string, Entry> {
  return index.playlistsFor(track);
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

export async function addToPlaylist(playlistId: string, track: Resource): Promise<void> {
  await addManyToPlaylist(playlistId, [track]);
}

/** Adds several songs at once (in order), in batches Apple accepts. */
export async function addManyToPlaylist(playlistId: string, tracks: Resource[]): Promise<void> {
  if (!tracks.length) return;
  forgetUndo(playlistId);
  for (let i = 0; i < tracks.length; i += 100) {
    await addTracksToPlaylist(playlistId, tracks.slice(i, i + 100));
  }
  await mutateCollection("playlist", playlistId, (list) => [...list, ...tracks.map((t) => ({ ...slimTrack(t), orchardPending: true }))]);
  bump();
  scheduleTailSync(playlistId);
}

// --- swap songs we just added (cached by Apple Music id) for their real library entries ---

const isCatalogEntry = (t: Resource) => t.type === "songs" || /^\d+$/.test(t.id);
/** Songs we appended locally and haven't confirmed with Apple yet. */
const isPlaceholder = (t: Resource) => t.orchardPending === true;
const catalogOf = (t: Resource) => t.attributes?.playParams?.catalogId ?? (isCatalogEntry(t) ? t.id : undefined);
/** Playlists re-downloaded this session, so their entries are exactly what Apple has. */
const verified = new Set<string>();

async function refreshFromApple(playlistId: string): Promise<void> {
  await revalidate("playlist", playlistId, { force: true });
  verified.add(playlistId);
}
const tailTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * A few seconds after adding songs, read just the end of the playlist from
 * Apple (where new songs go) and replace our placeholder entries with the
 * real ones, so removing or reordering them later works right away.
 */
function scheduleTailSync(playlistId: string, attempt = 0): void {
  clearTimeout(tailTimers.get(playlistId));
  tailTimers.set(
    playlistId,
    setTimeout(() => {
      void syncTail(playlistId).then(
        (left) => left > 0 && attempt < 3 && scheduleTailSync(playlistId, attempt + 1),
        (err) => console.warn("[orchard] couldn't sync newly added songs", err)
      );
    }, 3000 + attempt * 7000)
  );
}

/** Returns how many placeholder entries are still left. */
async function syncTail(playlistId: string): Promise<number> {
  const cached = await readCache("playlist", playlistId);
  if (!cached) return 0;
  const first = cached.tracks.findIndex(isPlaceholder);
  if (first < 0) return 0;
  const real: Resource[] = [];
  for (let offset = first; offset < cached.tracks.length + 100; offset += 100) {
    const page = await api(`/v1/me/library/playlists/${playlistId}/tracks`, { offset, limit: 100 }).catch(() => null);
    const data = page?.data ?? [];
    real.push(...data);
    if (data.length < 100) break;
  }
  const byCatalog = new Map<string, Resource[]>();
  for (const r of real) {
    const c = catalogOf(r);
    if (c) byCatalog.set(c, [...(byCatalog.get(c) ?? []), r]);
  }
  let left = 0;
  await mutateCollection("playlist", playlistId, (list) =>
    list.map((t, i) => {
      if (!isPlaceholder(t)) return t;
      const c = catalogOf(t);
      const match = (c && byCatalog.get(c)?.shift()) ?? (i >= first && real[i - first]?.attributes?.name === t.attributes?.name ? real[i - first] : undefined);
      if (!match) {
        left++;
        return t;
      }
      return slimTrack(match);
    })
  );
  bump();
  return left;
}

/** A playlist entry Apple can delete: a library song id ("i.…"), not a catalog id. */
const deletable = (e: Entry | undefined): e is Entry => !!e && e.type.startsWith("library-") && !/^\d+$/.test(e.id);
/** After a re-download, a "songs" entry is real too: a playlist song that isn't in your library. */
const deletableAfterRefresh = (e: Entry | undefined): e is Entry => !!e && (e.type === "songs" || deletable(e));

/**
 * Removes several songs from a playlist (each one's every occurrence).
 *
 * Songs added from Orchard are cached under their Apple Music (catalog) id
 * until the playlist is next downloaded, and Apple can't delete by that id
 * ("500 Unable to delete tracks"). If an entry isn't a library id, or Apple
 * refuses, we re-download the playlist once to learn the real ids and retry.
 */
export async function removeManyFromPlaylist(playlistId: string, tracks: Resource[]): Promise<void> {
  forgetUndo(playlistId);
  const done: Resource[] = [];
  let refreshed = false;
  const refresh = async () => {
    if (refreshed) return;
    refreshed = true;
    await refreshFromApple(playlistId);
  };
  const entryFor = (track: Resource): Entry | undefined => {
    const e = index.playlistsFor(track).get(playlistId);
    if (deletable(e)) return e;
    const lib = libraryIdOf(track);
    return lib ? { id: lib, type: "library-songs" } : e;
  };
  try {
    if (tracks.some((t) => !deletable(entryFor(t)))) await refresh();
    for (const track of tracks) {
      let entry = entryFor(track);
      try {
        if (!deletable(entry)) throw Object.assign(new Error("not a library entry"), { local: true });
        await removeTrackFromPlaylist(playlistId, entry.id, entry.type);
      } catch (err) {
        if (refreshed && !(err as { local?: boolean }).local) throw err;
        await refresh();
        entry = entryFor(track);
        if (!entry && !index.playlistsFor(track).has(playlistId)) {
          done.push(track); // it's not in the playlist after all
          continue;
        }
        if (!deletableAfterRefresh(entry)) throw new Error(`Apple hasn't finished syncing “${track.attributes?.name ?? "this song"}” yet. Try again in a minute.`);
        await removeTrackFromPlaylist(playlistId, entry.id, entry.type);
      }
      done.push(track);
    }
  } finally {
    if (done.length) {
      await mutateCollection("playlist", playlistId, (list) => list.filter((t) => !done.some((d) => sameSong(t, d))));
      bump();
    }
  }
}

export async function removeFromPlaylist(playlistId: string, track: Resource): Promise<void> {
  await removeManyFromPlaylist(playlistId, [track]);
}

export async function newPlaylist(name: string, tracks: Resource[]): Promise<Resource | undefined> {
  const created = await createPlaylist(name, tracks);
  // A record of every playlist Orchard itself creates (localStorage "orchard.createdPlaylists"),
  // so a playlist nobody remembers making can be traced.
  const log = loadSetting<{ name: string; at: string; songs: number }[]>("createdPlaylists", []);
  saveSetting("createdPlaylists", [...log, { name, at: new Date().toISOString(), songs: tracks.length }].slice(-100));
  // The playlist exists now; a failed list refresh shows in the sidebar, it doesn't undo the creation.
  await loadPlaylists().catch(() => {});
  if (created) {
    index.setPlaylist(created.id, tracks.map(slimTrack));
    bump();
  }
  return created;
}

export async function removeSongFromLibrary(track: Resource): Promise<void> {
  const inPlaylists = [...index.playlistsFor(track).keys()];
  await removeFromLibrary(track);
  await Promise.all(
    inPlaylists.map((pid) => mutateCollection("playlist", pid, (tracks) => tracks.filter((t) => !sameSong(t, track))))
  );
  bump();
}

// ---------------------------------------------------------------------------
// Reordering (drag and drop)
// ---------------------------------------------------------------------------

/** The last move or cleanup, for undo. `count`: how many songs it left. */
let lastReorder: { playlistId: string; before: Resource[]; count: number } | null = null;
/** Undo sends the whole old list, which would drop songs added since. */
const forgetUndo = (playlistId: string) => {
  if (lastReorder?.playlistId === playlistId) lastReorder = null;
};

async function saveOrder(playlistId: string, order: Resource[]): Promise<void> {
  // Send each entry back exactly as Apple listed it: library songs ("i.…")
  // and, for songs that aren't in your library, Apple Music songs.
  const entries = order.map((t) => ({ id: t.id, type: t.type }));
  await replacePlaylistTracks(playlistId, entries);
  await mutateCollection("playlist", playlistId, () => order);
  bump();
  // Make sure Apple kept every song (the whole list is replaced at once).
  try {
    const page = await api(`/v1/me/library/playlists/${playlistId}/tracks`, { limit: 1 });
    const total = page.meta?.total;
    if (total !== undefined && total !== order.length) {
      console.warn("[orchard] reorder: Apple reports", total, "songs, expected", order.length);
      await revalidate("playlist", playlistId, { force: true });
    }
  } catch {
    /* verification is best-effort */
  }
}

/** The playlist's entries exactly as Apple has them, ready to be sent back. */
async function confirmedTracks(playlistId: string, again: string): Promise<Resource[]> {
  let cached = await readCache("playlist", playlistId);
  if (!cached) throw new Error("This playlist isn't loaded yet.");
  // Songs added from Orchard need their real entries first.
  if (cached.tracks.some(isPlaceholder)) {
    await syncTail(playlistId);
    cached = await readCache("playlist", playlistId);
  }
  // Still unconfirmed entries (or an older cache with Apple Music ids in it):
  // re-download the playlist once so we send back exactly what Apple has.
  if (!cached || cached.tracks.some(isPlaceholder) || (cached.tracks.some(isCatalogEntry) && !verified.has(playlistId))) {
    const count = cached?.tracks.length;
    await refreshFromApple(playlistId);
    cached = await readCache("playlist", playlistId);
    if (!cached) throw new Error("Couldn't load this playlist.");
    if (count !== undefined && cached.tracks.length !== count) {
      throw new Error(`The playlist changed on Apple Music, so the list was refreshed. ${again}`);
    }
  }
  return cached.tracks;
}

const REORDER_BLOCKED = (t: Resource) => !t.type.startsWith("library-") && t.type !== "songs";

/** How many songs Apple says the playlist has. */
async function appleTotal(playlistId: string): Promise<number | undefined> {
  const page = await api(`/v1/me/library/playlists/${playlistId}/tracks`, { limit: 1 });
  return page.meta?.total;
}

/**
 * Take songs out of a playlist or swap them for others (playlist cleanup).
 * `seen` is the list the choices were made on: if the playlist has changed
 * since, on any device, nothing is sent. The list as it was is backed up and
 * can be put back with undoReorder. Returns a warning if Apple's count
 * doesn't add up afterwards.
 */
export async function cleanPlaylist(playlistId: string, seen: Resource[], changes: Map<number, Change>): Promise<string | null> {
  if (!changes.size) return null;
  const again = "Look over your choices and try again.";
  const changed = () => new Error(`This playlist has changed since you made your choices. ${again}`);
  await revalidate("playlist", playlistId);
  const before = await confirmedTracks(playlistId, again);
  if (before.length !== seen.length || before.some((t, i) => t.id !== seen[i].id)) throw changed();
  const total = await appleTotal(playlistId);
  if (total !== undefined && total !== before.length) {
    await refreshFromApple(playlistId);
    throw changed();
  }
  const byId = canDeleteById(before, changes) && [...changes.keys()].every((i) => deletableAfterRefresh(before[i]));
  if (!byId && before.some(REORDER_BLOCKED)) throw new Error("This playlist has items Orchard can't save back (e.g. music videos), so it can only remove songs that are in it once.");

  await cacheSet(`backup:order:${playlistId}`, { savedAt: Date.now(), tracks: before });
  const kept = new Set(before);
  const after = applyChanges(before, changes).map((t) => (kept.has(t) ? t : { ...slimTrack(t), orchardPending: true }));
  lastReorder = { playlistId, before, count: after.length };
  if (byId) {
    const gone = new Set<Resource>();
    try {
      for (const i of changes.keys()) {
        await removeTrackFromPlaylist(playlistId, before[i].id, before[i].type);
        gone.add(before[i]);
      }
    } finally {
      if (gone.size) await mutateCollection("playlist", playlistId, () => before.filter((t) => !gone.has(t)));
      else lastReorder = null;
      bump();
    }
  } else {
    try {
      await replacePlaylistTracks(playlistId, after.map((t) => ({ id: t.id, type: t.type })));
    } catch (err) {
      lastReorder = null;
      throw err;
    }
    await mutateCollection("playlist", playlistId, () => after);
    bump();
    if (after.some(isPlaceholder)) scheduleTailSync(playlistId);
  }

  // Apple can take a moment to count again.
  for (let i = 0; i < 3; i++) {
    const now = await appleTotal(playlistId).catch(() => undefined);
    if (now === undefined || now === after.length) return null;
    if (i === 2) return `Apple Music reports ${now} songs, but there should be ${after.length}. If something is missing, press Undo.`;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}

/**
 * Move songs within a playlist. `from` / `to` are positions in the playlist's
 * own order (see `moveIndices`). The previous order is kept for undo, and a
 * backup is saved locally before anything is sent.
 */
export async function reorderPlaylist(playlistId: string, from: number[], to: number): Promise<void> {
  const before = await confirmedTracks(playlistId, "Try the move again.");
  if (before.some(REORDER_BLOCKED)) {
    throw new Error("This playlist has items Orchard can't reorder (e.g. music videos).");
  }
  const after = moveIndices(before, from, to);
  if (after.every((t, i) => t === before[i])) return;
  await cacheSet(`backup:order:${playlistId}`, { savedAt: Date.now(), tracks: before });
  await saveOrder(playlistId, after);
  lastReorder = { playlistId, before, count: after.length };
}

/** Undo the last move (Ctrl+Z). Returns false if there's nothing to undo here. */
export async function undoReorder(playlistId: string): Promise<boolean> {
  if (!lastReorder || lastReorder.playlistId !== playlistId) return false;
  const { before, count } = lastReorder;
  const total = await appleTotal(playlistId);
  if (total !== undefined && total > count) {
    throw new Error("This playlist has more songs now than after your change, so undoing could lose some. Nothing was changed.");
  }
  lastReorder = null;
  await saveOrder(playlistId, before);
  return true;
}
