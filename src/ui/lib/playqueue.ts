/**
 * Pure queue logic from the playback core (state/player.ts), kept here so it
 * can be unit-tested without MusicKit. Apple drops unplayable songs from a
 * queue, so indexes shift: songs are always matched by id, never by position.
 */
import type { Resource } from "../musickit/types";
import { shuffleKeepFirst } from "./queue.ts";

/** Anything with a MusicKit-style id (queue items). */
export type ItemLike = { id: string };

/** Is this queue item the given song? (library id, playParams id or catalog id) */
export function matchesItem(track: Resource, item: ItemLike): boolean {
  const pp = track.attributes?.playParams;
  return track.id === item.id || pp?.id === item.id || pp?.catalogId === item.id;
}

/**
 * Where `want` ended up in a queue Apple built from a list. Tries the list
 * index first (the usual case), then searches. -1 when it was dropped.
 */
export function findInQueue(want: Resource | undefined, items: ItemLike[], hint: number): number {
  if (!want) return -1;
  if (items[hint] && matchesItem(want, items[hint])) return hint;
  return items.findIndex((it) => matchesItem(want, it));
}

/** Every id a list's songs can show up under in a queue. */
export function idKeys(list: Resource[]): Set<string> {
  const keys = new Set<string>();
  for (const t of list) {
    const pp = t.attributes?.playParams;
    for (const k of [t.id, pp?.id, pp?.catalogId]) if (k) keys.add(k);
  }
  return keys;
}

/**
 * The new Up Next when shuffle is toggled mid-song. The current song keeps
 * playing; Up Next becomes:
 *   on  -> every other song of the list, shuffled
 *   off -> the rest of the list in its original order (from the current song)
 * Songs added with Play Next / Play Later (not from the list) stay at the
 * front, in their order: `extras` are their offsets in `upcoming`.
 */
export function planUpNext(
  context: Resource[],
  current: ItemLike,
  upcoming: ItemLike[],
  on: boolean,
  random: () => number = Math.random
): { index: number; extras: number[]; next: Resource[] } {
  const index = context.findIndex((t) => matchesItem(t, current));
  const keys = idKeys(context);
  const extras: number[] = [];
  upcoming.forEach((it, k) => {
    if (!keys.has(it.id)) extras.push(k);
  });
  const others = context.filter((_, i) => i !== index);
  const next = on ? shuffleKeepFirst(others, undefined, random) : index >= 0 ? context.slice(index + 1) : others;
  return { index, extras, next };
}

/** The slice of the queue a session save covers. */
export type SaveWindow = { from: number; to: number; ids: string[] };

/**
 * Which part of the queue to save: up to `size` songs starting a little
 * before the current one. The previous window is kept while the current song
 * is inside it, so moving to the next song doesn't change what's saved.
 */
export function chooseWindow(prev: SaveWindow | null, pos: number, len: number, before = 100, size = 12000): { from: number; to: number } {
  const keep = !!prev && pos >= prev.from && pos < Math.min(len, prev.to);
  const from = keep ? prev!.from : Math.max(0, pos - before);
  return { from, to: Math.min(len, from + size) };
}

/** Same songs in the same window as last time? (then only the position needs saving) */
export function sameWindow(prev: SaveWindow | null, from: number, ids: string[]): boolean {
  return !!prev && prev.from === from && prev.ids.length === ids.length && ids.every((id, i) => id === prev.ids[i]);
}
