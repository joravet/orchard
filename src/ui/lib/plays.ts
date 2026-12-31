/**
 * Plays and skips, counted by Orchard itself (Apple doesn't share them per
 * song). Pure, unit-tested; state/plays.ts follows the player.
 */
import type { Resource } from "../musickit/types.ts";
import { trackKeys } from "./ids.ts";

/** p: plays, s: skips, t: last play or skip here, h: last seen in Apple's Recently Played (any device). */
export type SongLog = { p?: number; s?: number; t?: number; h?: number };
export type PlayLog = { /** When counting began. */ since: number; songs: Record<string, SongLog> };
export type SongCount = { plays: number; skips: number };

/** A play: half of the song, or 4 minutes (the same rule as Last.fm). */
export const isPlay = (listened: number, duration: number): boolean => duration > 0 && listened >= Math.min(duration / 2, 240);

/**
 * A skip: Next before the middle of the song, even right away (you saw what it
 * was and didn't want it). Leaving a song that was resumed or moved ahead
 * doesn't count: more of it was heard than this time shows.
 */
export const isSkip = (listened: number, position: number, duration: number): boolean => 
  duration > 0 && position <= listened + 15 && !isPlay(listened, duration) && position < duration / 2;

/** What a song is counted under. The Apple Music id if known: it's the same in every playlist. */
export function logKey(id: string, track?: Resource): string | null {
  const keys = track ? trackKeys(track) : [];
  const own = /^\d+$/.test(id) ? `c:${id}` : id.startsWith("i.") ? `l:${id}` : null;
  // The queue entry can lag behind the song that's playing: only trust it if it's the same one.
  const all = own && !keys.includes(own) ? [own] : keys;
  return all.find((k) => k.startsWith("c:")) ?? all.find((k) => k.startsWith("l:")) ?? null;
}

const entries = (log: PlayLog, track: Resource) => trackKeys(track).flatMap((k) => log.songs[k] ?? []);

export function countOf(log: PlayLog, track: Resource): SongCount {
  return entries(log, track).reduce((n, e) => ({ plays: n.plays + (e.p ?? 0), skips: n.skips + (e.s ?? 0) }), { plays: 0, skips: 0 });
}

/** Skipped at least three times, and at least three out of four times it came up. */
export const oftenSkipped = (c: SongCount): boolean => c.skips >= 3 && c.skips >= c.plays * 3;

/** How long Orchard counts before it calls a song "not played". */
export const UNPLAYED_AFTER_DAYS = 90;
export const unplayedFrom = (log: PlayLog): number => log.since + UNPLAYED_AFTER_DAYS * 86_400_000;

/** Songs in the playlist since before counting began that haven't been heard since, longest in your library first. */
export function unplayed(log: PlayLog, tracks: Resource[], heardElsewhere: Set<string>, now: number): { index: number; track: Resource }[] {
  if (now < unplayedFrom(log)) return [];
  const added = (t: Resource) => Date.parse(t.attributes?.dateAdded ?? "") || 0;
  return tracks
    .map((track, index) => ({ index, track }))
    .filter(({ track }) => track.attributes?.playParams && added(track) < log.since && !entries(log, track).some((e) => e.p || e.h) && !trackKeys(track).some((k) => heardElsewhere.has(k)))
    .sort((a, b) => added(a.track) - added(b.track) || a.index - b.index);
}

/** A saved log, if it really is one. */
export function readLog(x: unknown): PlayLog | null {
  const log = x as PlayLog | null | undefined;
  return log && typeof log.since === "number" && log.since > 0 && !!log.songs && typeof log.songs === "object" ? { since: log.since, songs: { ...log.songs } } : null;
}
