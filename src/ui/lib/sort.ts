/**
 * Track sorting, matching the options Apple Music offers for playlists.
 * Pure + unit-tested.
 */
import type { Resource } from "../musickit/types.ts";

export type SortKey = "playlist" | "title" | "artist" | "album" | "dateAdded" | "releaseDate" | "duration";
export type SortDir = "asc" | "desc";
export type SortState = { key: SortKey; dir: SortDir };

export const DEFAULT_SORT: SortState = { key: "playlist", dir: "asc" };

export const SORT_OPTIONS: { key: SortKey; label: string; asc: string; desc: string }[] = [
  { key: "playlist", label: "Playlist Order", asc: "First added first", desc: "Recently added first" },
  { key: "title", label: "Title", asc: "A to Z", desc: "Z to A" },
  { key: "artist", label: "Artist", asc: "A to Z", desc: "Z to A" },
  { key: "album", label: "Album", asc: "A to Z", desc: "Z to A" },
  { key: "dateAdded", label: "Date Added to Library", asc: "Oldest first", desc: "Newest first" },
  { key: "releaseDate", label: "Release Date", asc: "Oldest first", desc: "Newest first" },
  { key: "duration", label: "Time", asc: "Shortest first", desc: "Longest first" },
];

/** Natural direction when you first pick a key (dates read best newest-first). */
export function defaultDir(key: SortKey): SortDir {
  return key === "dateAdded" || key === "releaseDate" ? "desc" : "asc";
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const text = (s: string | undefined) => s ?? "";

type Cmp = (a: Resource, b: Resource) => number;

const byTrackPosition: Cmp = (a, b) =>
  (a.attributes?.discNumber ?? 1) - (b.attributes?.discNumber ?? 1) ||
  (a.attributes?.trackNumber ?? 0) - (b.attributes?.trackNumber ?? 0);

const comparators: Record<Exclude<SortKey, "playlist">, Cmp> = {
  title: (a, b) =>
    collator.compare(text(a.attributes?.name), text(b.attributes?.name)) ||
    collator.compare(text(a.attributes?.artistName), text(b.attributes?.artistName)),
  artist: (a, b) =>
    collator.compare(text(a.attributes?.artistName), text(b.attributes?.artistName)) ||
    collator.compare(text(a.attributes?.albumName), text(b.attributes?.albumName)) ||
    byTrackPosition(a, b),
  album: (a, b) =>
    collator.compare(text(a.attributes?.albumName), text(b.attributes?.albumName)) || byTrackPosition(a, b),
  dateAdded: (a, b) => text(a.attributes?.dateAdded).localeCompare(text(b.attributes?.dateAdded)),
  releaseDate: (a, b) => text(a.attributes?.releaseDate).localeCompare(text(b.attributes?.releaseDate)),
  duration: (a, b) => (a.attributes?.durationInMillis ?? 0) - (b.attributes?.durationInMillis ?? 0),
};

/** Fields some tracks may lack; those tracks always sort to the bottom. */
const optionalField: Partial<Record<SortKey, (r: Resource) => unknown>> = {
  dateAdded: (r) => r.attributes?.dateAdded,
  releaseDate: (r) => r.attributes?.releaseDate,
};

export function sortTracks(tracks: Resource[], { key, dir }: SortState): Resource[] {
  if (key === "playlist") return dir === "asc" ? tracks : [...tracks].reverse();
  const cmp = comparators[key];
  const has = optionalField[key];
  const sign = dir === "asc" ? 1 : -1;
  return tracks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      if (has) {
        const ha = !!has(a.t);
        const hb = !!has(b.t);
        if (ha !== hb) return ha ? -1 : 1;
      }
      return sign * cmp(a.t, b.t) || a.i - b.i; // stable
    })
    .map((x) => x.t);
}

/** Whether a sort option can work for this list (e.g. dateAdded needs the field). */
export function sortAvailable(tracks: Resource[], key: SortKey): boolean {
  const has = optionalField[key];
  if (!has || tracks.length === 0) return true;
  return tracks.some((t) => !!has(t));
}

/**
 * Move the items at `from` (any order, may be non-contiguous) so they sit
 * before position `to` of the original list (0..length), keeping their
 * relative order. Returns a new array.
 */
export function moveIndices<T>(list: T[], from: number[], to: number): T[] {
  const set = new Set(from.filter((i) => i >= 0 && i < list.length));
  if (!set.size) return list.slice();
  const moving = list.filter((_, i) => set.has(i));
  const rest = list.filter((_, i) => !set.has(i));
  let at = to;
  for (const i of set) if (i < to) at--;
  at = Math.max(0, Math.min(rest.length, at));
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

/**
 * The same move expressed in display positions, for a list shown reversed
 * ("Recently added first"): converts display indices / insertion point to
 * positions in the underlying order.
 */
export function displayMoveToUnderlying(n: number, from: number[], to: number, reversed: boolean): { from: number[]; to: number } {
  if (!reversed) return { from, to };
  return { from: from.map((d) => n - 1 - d), to: n - to };
}
