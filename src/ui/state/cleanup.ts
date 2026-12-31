/**
 * Playlist cleanup: keeps a list of what's worth a look in your own playlists
 * (songs that can't be played, are in there twice, or nearly always get
 * skipped), and looks up
 * stand-ins. It never changes a playlist: that only happens when you apply
 * your choices in the review window (components/CleanupReview.tsx).
 */
import { cacheGet, cacheSet } from "../lib/cache";
import { findIssues, issueKeys, openIssues, pickReplacement, type Issues } from "../lib/cleanup";
import { catalogIdOf } from "../lib/ids";
import { api, storefront } from "../musickit/bridge";
import type { Resource } from "../musickit/types";
import { collectionUpdated, readCache } from "./collections";
import { canEdit, libraryStore } from "./membership";
import { isKeyOf, playsChanged, playsReady, songCount } from "./plays";
import { createStore } from "./store";

const SAVE_KEY = "cleanup.v1";
type Saved = { ignored: string[]; seen: string[] };

export const cleanupStore = createStore({
  /** What's open per playlist. */
  issues: {} as Record<string, Issues>,
  /** Playlists with something you haven't looked at yet. */
  fresh: {} as Record<string, boolean>,
});

/** "playlist|issue": left as they are, and already shown to you. */
const ignored = new Set<string>();
const seen = new Set<string>();
const all = new Map<string, Issues>();
const own = (pid: string, set: Set<string>) => new Set([...set].filter((k) => k.startsWith(`${pid}|`)).map((k) => k.slice(pid.length + 1)));

const loaded = cacheGet<Saved>(SAVE_KEY).then((s) => {
  s?.ignored.forEach((k) => ignored.add(k));
  s?.seen.forEach((k) => seen.add(k));
});
const save = () => void cacheSet(SAVE_KEY, { ignored: [...ignored], seen: [...seen] } satisfies Saved);

export const countIssues = (i: Issues | undefined) => (i ? i.unavailable.length + i.dupes.length + i.skipped.length : 0);

function show(pid: string): void {
  const found = all.get(pid);
  if (!found) return;
  const open = openIssues(found, own(pid, ignored));
  const known = own(pid, seen);
  const s = cleanupStore.get();
  cleanupStore.set({ issues: { ...s.issues, [pid]: open }, fresh: { ...s.fresh, [pid]: issueKeys(open).some((k) => !known.has(k)) } });
}

async function check(pid: string, tracks: Resource[]): Promise<void> {
  await Promise.all([loaded, playsReady()]);
  all.set(pid, findIssues(tracks, songCount));
  show(pid);
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
function checkSoon(pid: string, tracks: Resource[]): void {
  clearTimeout(timers.get(pid));
  timers.set(pid, setTimeout(() => void check(pid, tracks), 400));
}

let started = false;
/** Checks each of your playlists when it's loaded or changes (from the copies Orchard has anyway: no extra requests). */
export function startCleanup(): void {
  if (started) return;
  started = true;
  const editable = (id: string) => canEdit(libraryStore.get().playlists.find((p) => p.id === id));
  collectionUpdated.add((kind, id, value) => kind === "playlist" && editable(id) && checkSoon(id, value.tracks));
  // A song you just played or skipped can join or leave the list.
  playsChanged.add((key) => {
    void (async () => {
      for (const pid of [...all.keys()]) {
        const c = await readCache("playlist", pid);
        if (c?.tracks.some((t) => isKeyOf(key, t))) checkSoon(pid, c.tracks);
      }
    })();
  });
  const saved = async () => {
    for (const p of libraryStore.get().playlists) {
      if (all.has(p.id) || !canEdit(p)) continue;
      const c = await readCache("playlist", p.id);
      if (c && !all.has(p.id)) await check(p.id, c.tracks);
    }
  };
  setTimeout(() => void saved(), 8000);
}

export function markCleanupSeen(pid: string): void {
  const open = cleanupStore.get().issues[pid];
  if (!open) return;
  issueKeys(open).forEach((k) => seen.add(`${pid}|${k}`));
  save();
  show(pid);
}

/** Leave this one as it is, and stop mentioning it. */
export function ignoreIssue(pid: string, key: string, on = true): void {
  if (on) ignored.add(`${pid}|${key}`);
  else ignored.delete(`${pid}|${key}`);
  save();
  show(pid);
}

/** What was found, minus what you chose to keep. */
export const visibleIssues = (pid: string, i: Issues) => openIssues(i, own(pid, ignored));
export const ignoredCount = (pid: string) => own(pid, ignored).size;
export function clearIgnored(pid: string): void {
  for (const k of [...ignored]) if (k.startsWith(`${pid}|`)) ignored.delete(k);
  save();
  show(pid);
}

// --- stand-ins for songs that are gone ----------------------------------------------------

const found = new Map<string, Promise<Resource | null>>();

/** The same song on Apple Music today, or null. Remembered until restart. */
export function findReplacement(gone: Resource): Promise<Resource | null> {
  let job = found.get(gone.id);
  if (!job) {
    found.set(gone.id, (job = lookUp(gone)));
    job.catch(() => found.delete(gone.id)); // a failed lookup is tried again next time
  }
  return job;
}

async function lookUp(gone: Resource): Promise<Resource | null> {
  const songs = `/v1/catalog/${storefront()}/songs`;
  // Apple knows which song took the place of an old id.
  const id = catalogIdOf(gone);
  if (id) {
    const page = await api(songs, { "filter[equivalents]": id }, { background: true });
    const hit = page.data?.find((s) => s.attributes?.playParams);
    if (hit) return hit;
  }
  const { name = "", artistName = "" } = gone.attributes ?? {};
  if (!name) return null;
  const page = await api(`/v1/catalog/${storefront()}/search`, { term: `${name.replace(/\s*[([].*$/, "") || name} ${artistName}`, types: "songs", limit: 25 }, { background: true });
  return pickReplacement(gone, page.results?.songs?.data ?? []);
}
