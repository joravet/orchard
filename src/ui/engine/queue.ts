/**
 * The play queue of the two-player engine: items, position, and what comes
 * next. Pure, so it can be tested without a player. Queues reach 12,000 songs:
 * every edit is one pass over the list, and asking for the next song is O(1).
 */
import { RepeatMode, type MKMediaItem, type MKQueue, type Resource } from "../musickit/types.ts";
import { moveItem, songId } from "../lib/queue.ts";

/** One queue entry. Every entry gets its own object, so a song that's queued twice stays two entries. */
export function toItem(r: Resource): MKMediaItem {
  const a = r.attributes ?? {};
  return {
    id: songId(r),
    type: r.type,
    title: a.name,
    artistName: a.artistName,
    albumName: a.albumName,
    artwork: a.artwork,
    artworkURL: a.artwork?.url,
    playbackDuration: a.durationInMillis,
    isPlayable: true,
    attributes: a,
    href: r.type === "local-songs" ? r.href : undefined,
  };
}

export class PlayQueue implements MKQueue {
  items: MKMediaItem[] = [];
  position = -1;
  /** Goes up with every change of the items. */
  version = 0;

  get length(): number {
    return this.items.length;
  }
  get isEmpty(): boolean {
    return this.items.length === 0;
  }
  get current(): MKMediaItem | null {
    return this.items[this.position] ?? null;
  }

  set(list: Resource[], startWith = 0): void {
    if (!list.length && !this.items.length) return;
    this.items = list.map(toItem);
    this.position = Math.min(Math.max(0, Math.trunc(startWith) || 0), list.length - 1);
    this.version++;
  }

  /** Right after the current song, in the given order. */
  insertNext(list: Resource[]): void {
    this.insertAt(this.position + 1, list);
  }

  append(list: Resource[]): void {
    this.insertAt(this.items.length, list);
  }

  private insertAt(at: number, list: Resource[]): void {
    if (!list.length) return;
    this.items = this.items.slice(0, at).concat(list.map(toItem), this.items.slice(at));
    if (this.position < 0) this.position = 0;
    this.version++;
  }

  /** Only songs after the current one; other indexes are ignored. */
  removeAt(indices: number[]): void {
    const drop = new Set(indices.filter((i) => Number.isInteger(i) && i > this.position && i < this.items.length));
    if (!drop.size) return;
    this.items = this.items.filter((_, i) => !drop.has(i));
    this.version++;
  }

  /** `to` is the gap it lands in, counted before the move. Never at or above the current song. */
  move(from: number, to: number): void {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from <= this.position || from >= this.items.length) return;
    const gap = Math.min(this.items.length, to);
    if (gap <= this.position || gap === from || gap === from + 1) return;
    this.items = moveItem(this.items, from, gap);
    this.version++;
  }

  /** What follows by itself when the current song ends (-1 = nothing). */
  nextIndex(repeat: number): number {
    if (this.position < 0) return -1;
    if (repeat === RepeatMode.one) return this.position;
    return this.skipIndex(repeat);
  }

  /** Where the Next button goes: repeat one doesn't hold it back (-1 = nowhere). */
  skipIndex(repeat: number): number {
    if (this.position < 0) return -1;
    if (this.position < this.items.length - 1) return this.position + 1;
    return repeat === RepeatMode.all ? 0 : -1;
  }
}
