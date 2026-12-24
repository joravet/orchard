/**
 * Artist-name helpers for the new-release tracker (pure, unit-tested).
 */
import type { Resource } from "../musickit/types.ts";

/** "A, B & C feat. D" -> ["A", "B", "C", "D"] */
export function splitArtistNames(s: string | undefined): string[] {
  return (s ?? "")
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\bwith\b|\band\b(?=\s+[A-Z]))\s*/i)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Case/accent/punctuation-insensitive key for matching artist names. */
export function artistKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const IGNORE = new Set(["variousartists", "unknownartist", ""]);

/**
 * Artists with at least `minSongs` songs in the list. Each named artist on a
 * song counts (so features count too). Sorted by song count, most first.
 */
export type TopArtist = {
  name: string;
  key: string;
  count: number;
  /** A few catalog song ids credited to this artist (to find the *right* artist: LiSA, not LISA). */
  songs: string[];
};

export function topArtists(tracks: Resource[], minSongs: number): TopArtist[] {
  const counts = new Map<string, TopArtist>();
  for (const t of tracks) {
    const seen = new Set<string>();
    const pp = t.attributes?.playParams;
    const catalogId = pp?.catalogId ?? (t.type === "songs" ? t.id : undefined);
    // Count the full credit too ("Mumford & Sons" is one artist, not two);
    // names that don't match a real artist are dropped later.
    const credit = (t.attributes?.artistName ?? "").replace(/\s*\b(feat\.?|ft\.?|with)\s.*$/i, "").trim();
    for (const name of [credit, ...splitArtistNames(t.attributes?.artistName)]) {
      const key = artistKey(name);
      if (IGNORE.has(key) || seen.has(key)) continue;
      seen.add(key);
      let entry = counts.get(key);
      if (entry) entry.count++;
      else counts.set(key, (entry = { name, key, count: 1, songs: [] }));
      if (catalogId && entry.songs.length < 4 && !entry.songs.includes(catalogId)) entry.songs.push(catalogId);
    }
  }
  return [...counts.values()].filter((a) => a.count >= minSongs).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Pick the catalog artist for a name from the artists credited on your own
 * songs: the id that shows up most often under that name wins. Returns null
 * when none of the songs name it (e.g. a credit that isn't a real artist).
 * If every song is by the same single artist, that's the one, whatever the
 * spelling (あいみょん is "Aimyon" in some countries).
 */
export function voteArtist(key: string, songArtists: { id: string; name?: string }[][]): string | null {
  const votes = new Map<string, number>();
  for (const artists of songArtists) {
    for (const a of artists) {
      if (a.name !== undefined && artistKey(a.name) === key) votes.set(a.id, (votes.get(a.id) ?? 0) + 1);
    }
  }
  let best: string | null = null;
  let most = 0;
  for (const [id, n] of votes) if (n > most) [best, most] = [id, n];
  if (best) return best;
  const only = songArtists.filter((x) => x.length);
  const id = only[0]?.[0].id;
  return only.length >= 2 && only.every((x) => x.length === 1 && x[0].id === id) ? id : null;
}

/** "The Night Ferries" sorts under N. */
const sortName = (name: string) => name.replace(/^the\s+(?=\S)/i, "").trim();

/** The A–Z heading an artist belongs under; "#" for digits, symbols and other scripts. */
export function artistLetter(name: string): string {
  const c = sortName(name).normalize("NFKD")[0]?.toUpperCase() ?? "";
  return /[A-Z]/.test(c) ? c : "#";
}

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Artists sorted by name under their letters, "#" last. */
export function groupByLetter(artists: Resource[]): { letter: string; items: Resource[] }[] {
  const groups = new Map<string, { name: string; a: Resource }[]>();
  for (const a of artists) {
    const name = a.attributes?.name ?? "";
    const letter = artistLetter(name);
    if (!groups.has(letter)) groups.set(letter, []);
    groups.get(letter)!.push({ name: sortName(name), a });
  }
  return [...groups]
    .sort(([x], [y]) => (x === "#" ? 1 : y === "#" ? -1 : x < y ? -1 : 1))
    .map(([letter, list]) => ({ letter, items: list.sort((x, y) => byName.compare(x.name, y.name)).map((x) => x.a) }));
}

/** From name-search hits, the artist whose name matches - exact spelling (case) first. */
export function pickSearchHit(name: string, hits: { id: string; name?: string }[]): string | null {
  const key = artistKey(name);
  const same = hits.filter((h) => artistKey(h.name ?? "") === key);
  return (same.find((h) => h.name === name) ?? same[0])?.id ?? null;
}

/** YYYY-MM-DD for a Date (local time). */
export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// --- matching a release's songs against a playlist ---------------------------------

/** Any script counts (Japanese titles used to come out empty, so they all looked like the same song). */
const norm = (s: string | undefined) => {
  const lower = (s ?? "").toLowerCase().trim();
  const bare = lower
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/\s*[([](feat|ft|with)\.?[^)\]]*[)\]]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
  return bare || lower;
};

export type PlaylistIndex = { ids: Set<string>; names: Set<string> };

/** Catalog ids and "song|artist" names in a playlist (for matching releases). */
export function indexPlaylist(tracks: Resource[]): PlaylistIndex {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const t of tracks) {
    const a = t.attributes ?? {};
    const cid = a.playParams?.catalogId ?? (t.type === "songs" ? t.id : undefined);
    if (cid) ids.add(cid);
    if (a.name) names.add(`${norm(a.name)}|${artistKey(a.artistName ?? "")}`);
  }
  return { ids, names };
}

/** How many of a release's songs are already in the playlist (null = unknown). */
export function addedCount(r: { artistName: string; tracks?: { id: string; name: string }[] }, idx: PlaylistIndex): number | null {
  if (!r.tracks?.length) return null;
  const artist = artistKey(r.artistName);
  return r.tracks.filter((t) => idx.ids.has(t.id) || idx.names.has(`${norm(t.name)}|${artist}`)).length;
}

/** "title|artist" key used to spot the same song in different places. */
export function songKey(title: string | undefined, artist: string | undefined): string {
  return `${norm(title)}|${artistKey(artist ?? "")}`;
}
