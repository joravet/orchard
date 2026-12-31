/**
 * Playlist cleanup: what's worth a look in a playlist (pure, unit-tested).
 * It only finds things. Nothing here, or anywhere else, acts on them by itself.
 */
import type { Resource } from "../musickit/types.ts";
import { songKey } from "./artists.ts";
import { catalogIdOf } from "./ids.ts";
import { oftenSkipped, type SongCount } from "./plays.ts";
import { isPlayable } from "./queue.ts";

/** A song at a position in the playlist's own order. */
export type Spot = { index: number; track: Resource };
export type DupeGroup = {
  key: string;
  /** "same": the very same song twice. "similar": same title, artist and length from another release. */
  kind: "same" | "similar";
  spots: Spot[];
};
export type Issues = {
  unavailable: { key: string; spot: Spot; /** Another copy in this playlist that does play. */ elsewhere?: Spot }[];
  dupes: DupeGroup[];
  /** Songs you nearly always skip, most skipped first. */
  skipped: { key: string; spot: Spot; count: SongCount }[];
};

/** Copies of a song this close in length count as the same recording (a live version rarely does). */
const SAME_LENGTH_MS = 4000;

const lengthOf = (t: Resource) => t.attributes?.durationInMillis;
const closeInLength = (a: Resource, b: Resource) => {
  const [x, y] = [lengthOf(a), lengthOf(b)];
  return x === undefined || y === undefined || Math.abs(x - y) <= SAME_LENGTH_MS;
};
const nameKey = (t: Resource) => (t.attributes?.name && t.attributes.artistName ? songKey(t.attributes.name, t.attributes.artistName) : null);
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => void (m.get(k)?.push(v) ?? m.set(k, [v]));

export function findIssues(tracks: Resource[], countOf?: (t: Resource) => SongCount): Issues {
  const byName = new Map<string, Spot[]>();
  const unnamed = new Map<string, Spot[]>();
  tracks.forEach((track, index) => {
    const k = nameKey(track);
    push(k ? byName : unnamed, k ?? track.id, { index, track });
  });

  const issues: Issues = { unavailable: [], dupes: [], skipped: [] };
  // The same Apple Music song can carry another title in your library, so ids count on their own too.
  const byId = new Map<string, Spot[]>();
  tracks.forEach((track, index) => isPlayable(track) && push(byId, catalogIdOf(track) ?? track.id, { index, track }));
  const grouped = new Set<number>();
  const add = (kind: DupeGroup["kind"], spots: Spot[]) => {
    spots.sort((a, b) => a.index - b.index);
    spots.forEach((s) => grouped.add(s.index));
    issues.dupes.push({ key: `d:${spots.map((s) => s.track.id).sort().join(",")}`, kind, spots });
  };

  for (const spots of [...byName.values(), ...unnamed.values()]) {
    const playable = spots.filter((s) => isPlayable(s.track));
    for (const spot of spots) {
      if (isPlayable(spot.track)) continue;
      issues.unavailable.push({ key: `u:${spot.track.id}`, spot, elsewhere: playable.find((p) => closeInLength(p.track, spot.track)) });
    }
    // Split by length: a studio and a live version aren't copies of each other.
    const rest = [...playable].sort((a, b) => (lengthOf(a.track) ?? 0) - (lengthOf(b.track) ?? 0));
    while (rest.length) {
      const first = rest.shift()!;
      const group = [first];
      while (rest.length && closeInLength(first.track, rest[0].track)) group.push(rest.shift()!);
      if (group.length < 2) continue;
      const ids = new Set(group.map((s) => catalogIdOf(s.track) ?? s.track.id));
      add(ids.size === 1 ? "same" : "similar", group);
    }
  }
  for (const spots of byId.values()) if (spots.length > 1 && !spots.every((s) => grouped.has(s.index))) add("same", spots.filter((s) => !grouped.has(s.index)).length > 1 ? spots.filter((s) => !grouped.has(s.index)) : spots);

  if (countOf) {
    tracks.forEach((track, index) => {
      const count = countOf(track);
      if (isPlayable(track) && oftenSkipped(count)) issues.skipped.push({ key: `s:${track.id}`, spot: { index, track }, count });
    });
    issues.skipped.sort((a, b) => b.count.skips - a.count.skips || a.spot.index - b.spot.index);
  }
  issues.unavailable.sort((a, b) => a.spot.index - b.spot.index);
  issues.dupes.sort((a, b) => (a.kind === b.kind ? a.spots[0].index - b.spots[0].index : a.kind === "same" ? -1 : 1));
  return issues;
}

/** Without the ones you chose to keep as they are. */
export function openIssues(all: Issues, ignored: Set<string>): Issues {
  const open = <T extends { key: string }>(list: T[]) => list.filter((x) => !ignored.has(x.key));
  return { unavailable: open(all.unavailable), dupes: open(all.dupes), skipped: open(all.skipped) };
}
export const issueKeys = (i: Issues): string[] => [...i.unavailable, ...i.dupes, ...i.skipped].map((x) => x.key);

/** The best stand-in for a song that's gone, or null if nothing is clearly the same song. */
export function pickReplacement(gone: Resource, candidates: Resource[]): Resource | null {
  const want = nameKey(gone);
  const ok = candidates.filter((c) => isPlayable(c) && want !== null && nameKey(c) === want && closeInLength(c, gone));
  const score = (c: Resource) =>
    (c.attributes?.albumName === gone.attributes?.albumName ? 0 : 100_000) +
    (gone.attributes?.contentRating === c.attributes?.contentRating ? 0 : 10_000) +
    Math.abs((lengthOf(c) ?? 0) - (lengthOf(gone) ?? lengthOf(c) ?? 0));
  return ok.sort((a, b) => score(a) - score(b))[0] ?? null;
}

/** What to do with the entry at a position: take it out, or put another song in its place. */
export type Change = { remove: true } | { replace: Resource };

/** How many copies stay with these choices. */
export const countSpotsLeft = (d: DupeGroup, changes: Map<number, Change>) => d.spots.filter((s) => !changes.has(s.index)).length;

/** The playlist after the changes. Everything else keeps its place. */
export function applyChanges(tracks: Resource[], changes: Map<number, Change>): Resource[] {
  return tracks.flatMap((t, i) => {
    const c = changes.get(i);
    return !c ? [t] : "replace" in c ? [c.replace] : [];
  });
}

/**
 * Apple deletes by song id, which takes out every copy with that id. So that's
 * only safe when each removed entry's id is in the playlist once; otherwise
 * the whole list has to be saved.
 */
export function canDeleteById(tracks: Resource[], changes: Map<number, Change>): boolean {
  const count = new Map<string, number>();
  for (const t of tracks) count.set(t.id, (count.get(t.id) ?? 0) + 1);
  return [...changes].every(([i, c]) => "remove" in c && count.get(tracks[i]?.id) === 1);
}
