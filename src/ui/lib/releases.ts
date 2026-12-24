/**
 * New-release tracker: what counts as new on an artist's page (pure, unit-tested).
 *
 * An artist's own albums and singles are listed whole. For everything else
 * (guest spots, soundtracks, songs already out from an album that isn't) only
 * the new songs by that artist are listed.
 */
import type { Resource } from "../musickit/types.ts";
import { artistKey, splitArtistNames } from "./artists.ts";

/** The parts of an artist's page that can hold something new. */
export const RELEASE_VIEWS = ["latest-release", "singles", "full-albums", "live-albums", "compilation-albums", "appears-on-albums", "top-songs"] as const;

export type Watched = { id: string; name: string };
export type Range = { since: string; today: string };

/** Is it time to check again? */
export function scanDue(lastRun: number | null, now: number, everyHours: number): boolean {
  return lastRun === null || lastRun > now || now - lastRun >= everyHours * 3_600_000;
}

/** How many days back to look: a month, so late additions by Apple aren't missed; longer after a long break. */
export function lookBackDays(lastRun: number | null, now: number): number {
  const away = lastRun === null ? 0 : Math.ceil((now - lastRun) / 86_400_000);
  return Math.min(90, Math.max(30, away + 7));
}

const words = (s: string) => ` ${s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** Everyone credited on a song or album: its artists, plus "(feat. …)" in the title. */
function credits(r: Resource): string[] {
  const guests = [...(r.attributes?.name ?? "").matchAll(/[([]\s*(?:feat|ft|with)\b\.?\s*([^)\]]+)/gi)].map((m) => m[1]);
  return [r.attributes?.artistName ?? "", ...guests];
}

export function creditedOn(r: Resource, artist: string): boolean {
  const key = artistKey(artist);
  // A name that itself looks like a list ("Mumford & Sons") has to be found whole.
  const whole = splitArtistNames(artist).length > 1 ? words(artist) : null;
  return credits(r).some((c) => artistKey(c) === key || splitArtistNames(c).some((n) => artistKey(n) === key) || (whole !== null && words(c).includes(whole)));
}

const within = (d: string | undefined, { since, today }: Range) => !!d && d >= since && d <= today;

export type Finds = {
  /** The artist's own new releases. */
  albums: Resource[];
  /** Albums to look inside for new songs by this artist. */
  inside: Resource[];
  /** New songs found directly. */
  songs: Resource[];
};

/** Sorts out what's new on an artist's page. */
export function findNew(views: Record<string, { data?: Resource[] } | undefined>, artist: string, range: Range, guests: boolean): Finds {
  const albums = new Map<string, Resource>();
  const inside = new Map<string, Resource>();
  for (const view of RELEASE_VIEWS) {
    if (view === "top-songs") continue;
    for (const r of views[view]?.data ?? []) {
      const d = r.attributes?.releaseDate;
      if (!d || d < range.since) continue;
      const own = view === "latest-release" || view === "singles" || view === "full-albums" || creditedOn(r, artist);
      if (d > range.today) {
        if (own || guests) inside.set(r.id, r); // not out yet, but some of its songs may be
      } else if (own) albums.set(r.id, r);
      else if (guests) inside.set(r.id, r);
    }
  }
  for (const id of albums.keys()) inside.delete(id);
  const songs = (views["top-songs"]?.data ?? []).filter((s) => within(s.attributes?.releaseDate, range) && (guests || artistKey(splitArtistNames(s.attributes?.artistName)[0] ?? "") === artistKey(artist) || artistKey(s.attributes?.artistName ?? "") === artistKey(artist)));
  return { albums: [...albums.values()], inside: [...inside.values()], songs };
}

/** The new, playable songs by this artist on an album (a compilation's old songs don't count). */
export function newSongsOn(tracks: Resource[], artist: string, range: Range): Resource[] {
  return tracks.filter((t) => t.type === "songs" && !!t.attributes?.playParams && within(t.attributes?.releaseDate, range) && creditedOn(t, artist));
}

/** A list cut off by Apple while still inside the range: there may be more. */
export function needsMore(view: { data?: Resource[]; next?: string } | undefined, since: string): boolean {
  const last = view?.data?.[view.data.length - 1]?.attributes?.releaseDate;
  return !!view?.next && !!last && last >= since;
}

/** The same release under another id (clean/explicit versions, or re-delivered by the label). */
export function releaseKey(r: { name: string; artistName: string; releaseDate: string }): string {
  return `${r.name.toLowerCase().trim()}|${artistKey(r.artistName)}|${r.releaseDate}`;
}

const title = (name: string) => {
  const bare = name.replace(/\s*[([]\s*(?:feat|ft|with|from)\b[^)\]]*[)\]]/gi, "").replace(/\s+-\s+(?:single|ep)$/i, "");
  return words(bare).trim() || name.toLowerCase().trim();
};

/** Songs already on the list, so one that's on a single and on an album isn't listed twice. */
export class KnownSongs {
  private ids = new Set<string>();
  private titles = new Map<string, Set<string>>();

  private people(song: { name: string; artistName: string }): string[] {
    return credits({ id: "", type: "songs", attributes: song }).flatMap((c) => [c, ...splitArtistNames(c)]).map(artistKey).filter(Boolean);
  }
  add(song: { id: string; name: string; artistName: string }): void {
    this.ids.add(song.id);
    const t = title(song.name);
    if (!this.titles.has(t)) this.titles.set(t, new Set());
    for (const p of this.people(song)) this.titles.get(t)!.add(p);
  }
  has(song: { id: string; name: string; artistName: string }): boolean {
    if (this.ids.has(song.id)) return true;
    const by = this.titles.get(title(song.name));
    return !!by && this.people(song).some((p) => by.has(p));
  }
}
