/**
 * Listening stats: reading Apple Music's own summaries (what Replay is made
 * of) and the sums around them. Pure, unit-tested.
 */
import type { Resource } from "../musickit/types.ts";

/** "year-2026" or "month-2026-06" */
export type PeriodId = string;
export type SongStat = { id: string; plays: number };
export type ItemStat = { item: Resource; plays: number; minutes: number };
export type GenreStat = { name: string; plays: number; minutes: number };
export type Summary = {
  id: PeriodId;
  year: number;
  /** 1-12, or undefined for a whole year. */
  month?: number;
  minutes: number;
  songCount: number;
  artistCount: number;
  /** First and last play Apple has counted, as far as the lists show. */
  from?: string;
  to?: string;
  songs: SongStat[];
  artists: ItemStat[];
  albums: ItemStat[];
  genres: GenreStat[];
};

export const yearId = (y: number): PeriodId => `year-${y}`;
export const monthId = (y: number, m: number): PeriodId => `month-${y}-${String(m).padStart(2, "0")}`;
export function parsePeriod(id: PeriodId): { year: number; month?: number } {
  const [, y, m] = id.match(/^(?:year|month)-(\d{4})(?:-(\d{2}))?$/) ?? [];
  return { year: Number(y), ...(m ? { month: Number(m) } : {}) };
}

/**
 * The lists to ask for. A month's "top-songs" is a trap: it's the whole
 * year's list again. The month's own songs are in "top-songs-for-months",
 * which years don't have.
 */
export const viewsFor = (id: PeriodId): string => ["top-artists", "top-albums", "top-genres", parsePeriod(id).month ? "top-songs-for-months" : "top-songs"].join(",");

type Attrs = { listenTimeInMinutes?: number; uniqueSongCount?: number; uniqueArtistCount?: number; playCount?: number; firstPlayed?: string; lastPlayed?: string; genreName?: string };
const attrs = (r: Resource) => (r.attributes ?? {}) as Attrs;

/** The song's Apple Music id. Apple leaves the link out of monthly lists, but the entry's own id holds it. */
export function songIdOf(r: Resource): string | null {
  const linked = r.relationships?.song?.data?.[0]?.id;
  if (linked) return linked;
  try {
    return atob(r.id).match(/song-(\d+)$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function readSummary(raw: Resource): Summary {
  const a = attrs(raw);
  const list = (view: string) => raw.views?.[view]?.data ?? [];
  const period = parsePeriod(raw.id);
  const songs = list(period.month ? "top-songs-for-months" : "top-songs");
  const items = (view: string, rel: string): ItemStat[] =>
    list(view).flatMap((r) => {
      const item = r.relationships?.[rel]?.data?.[0];
      return item?.attributes?.name ? [{ item, plays: attrs(r).playCount ?? 0, minutes: attrs(r).listenTimeInMinutes ?? 0 }] : [];
    });
  const dated = [...songs, ...list("top-artists"), ...list("top-albums"), ...list("top-genres")].map(attrs);
  return {
    id: raw.id,
    ...period,
    minutes: a.listenTimeInMinutes ?? 0,
    songCount: a.uniqueSongCount ?? 0,
    artistCount: a.uniqueArtistCount ?? 0,
    from: dated.flatMap((x) => x.firstPlayed ?? []).sort()[0],
    to: dated.flatMap((x) => x.lastPlayed ?? []).sort().at(-1),
    songs: songs.flatMap((r) => {
      const id = songIdOf(r);
      return id ? [{ id, plays: attrs(r).playCount ?? 0 }] : [];
    }),
    artists: items("top-artists", "artist"),
    albums: items("top-albums", "album"),
    genres: list("top-genres").flatMap((r) => (attrs(r).genreName ? [{ name: attrs(r).genreName!, plays: attrs(r).playCount ?? 0, minutes: attrs(r).listenTimeInMinutes ?? 0 }] : [])),
  };
}

export type Bar = { month: number; minutes: number; kind: "known" | "estimate" | "none" };

/**
 * Twelve months of a year. Apple has no summary for the running month, but the
 * year's total includes it: what the other months don't explain is that month.
 * Only worked out when it can be nothing else (one month missing at the end,
 * and nothing played before the first known month).
 */
export function monthBars(year: Summary, months: (Summary | null | undefined)[]): Bar[] {
  const bars: Bar[] = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, minutes: months[i]?.minutes ?? 0, kind: months[i] ? "known" : "none" }));
  const to = year.to ? new Date(year.to) : null;
  const from = year.from ? new Date(year.from) : null;
  if (!to || !from || to.getFullYear() !== year.year) return bars;
  const running = to.getMonth();
  const known = bars.findIndex((b) => b.kind === "known");
  const first = known >= 0 ? known : running; // a new year: only the running month so far
  if (bars.slice(running).some((b) => b.kind === "known") || !bars.slice(first, running).every((b) => b.kind === "known")) return bars;
  // A day of slack: Apple's month edges and yours can differ by a time zone.
  if (from.getTime() < new Date(year.year, first, 1).getTime() - 86_400_000) return bars;
  const rest = year.minutes - bars.reduce((n, b) => n + b.minutes, 0);
  if (rest > 0) bars[running] = { month: running + 1, minutes: rest, kind: "estimate" };
  return bars;
}

/**
 * Days the numbers cover: whole months, and a year from its first to its last
 * counted day. `isFirst`: the month Apple's counting began in, from that day on.
 */
export function daysCovered(s: Summary, isFirst = false): number {
  if (s.month) return new Date(s.year, s.month, 0).getDate() - (isFirst && s.from ? Math.max(0, new Date(s.from).getMonth() === s.month - 1 ? new Date(s.from).getDate() - 1 : 0) : 0);
  if (!s.from || !s.to) return 0;
  const day = (iso: string) => new Date(iso).setHours(0, 0, 0, 0);
  return Math.round((day(s.to) - day(s.from)) / 86_400_000) + 1;
}

const nf = new Intl.NumberFormat("en-US");
/** "180 hours", "6 h 20 min", "45 min" */
export function formatHours(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes >= 600) return `${nf.format(Math.round(minutes / 60))} hours`;
  const m = Math.round(minutes);
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/** "12% more than May", or null when there's nothing fair to compare with. Per day, so short months aren't "less". */
export function compareMonths(now: Summary, before: Summary | null | undefined, beforeName: string, beforeIsFirst = false): string | null {
  if (!before?.minutes || !now.month) return null;
  const change = Math.round((now.minutes / daysCovered(now) / (before.minutes / daysCovered(before, beforeIsFirst)) - 1) * 100);
  return change === 0 ? `Same as ${beforeName}` : `${Math.abs(change)}% ${change > 0 ? "more" : "less"} than ${beforeName}`;
}

/** A finished period stops changing; Apple is given two weeks to count the last plays. */
export function isSettled(id: PeriodId, savedAt: number): boolean {
  const { year, month } = parsePeriod(id);
  return savedAt > new Date(year, month ?? 12, 15).getTime();
}
