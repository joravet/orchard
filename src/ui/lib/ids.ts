/**
 * Song identity helpers + the playlist-membership index ("which of my
 * playlists is this song in?"). Pure, unit-tested.
 *
 * A song can show up as a library id ("i.abc") in one place and a catalog id
 * ("1440857781") in another, so each track is indexed under both.
 */
import type { Resource } from "../musickit/types.ts";

/** Catalog (Apple Music) id of a song, if it has one. */
export function catalogIdOf(t: Resource): string | undefined {
  const pp = t.attributes?.playParams;
  if (pp?.catalogId) return pp.catalogId;
  if (/^\d+$/.test(t.id)) return t.id;
  if (pp && !pp.isLibrary && /^\d+$/.test(pp.id)) return pp.id;
  return undefined;
}

/** Library id ("i.…") of a song, if it's in your library. */
export function libraryIdOf(t: Resource): string | undefined {
  if (t.id.startsWith("i.")) return t.id;
  const pp = t.attributes?.playParams;
  if (pp?.isLibrary && pp.id.startsWith("i.")) return pp.id;
  return undefined;
}

export function trackKeys(t: Resource): string[] {
  const keys: string[] = [];
  const cat = catalogIdOf(t);
  const lib = libraryIdOf(t);
  if (cat) keys.push(`c:${cat}`);
  if (lib) keys.push(`l:${lib}`);
  if (!keys.length) keys.push(`x:${t.id}`);
  return keys;
}

export function sameSong(a: Resource, b: Resource): boolean {
  const kb = new Set(trackKeys(b));
  return trackKeys(a).some((k) => kb.has(k));
}

/** How a song appears inside a particular playlist (needed to remove it). */
export type Entry = { id: string; type: string };

export class MembershipIndex {
  private byKey = new Map<string, Map<string, Entry>>();
  private byPlaylist = new Map<string, string[]>();

  setPlaylist(playlistId: string, tracks: Resource[]): void {
    this.clearPlaylist(playlistId);
    const keys: string[] = [];
    for (const t of tracks) {
      for (const k of trackKeys(t)) {
        let m = this.byKey.get(k);
        if (!m) this.byKey.set(k, (m = new Map()));
        if (!m.has(playlistId)) m.set(playlistId, { id: t.id, type: t.type });
        keys.push(k);
      }
    }
    this.byPlaylist.set(playlistId, keys);
  }

  clearPlaylist(playlistId: string): void {
    for (const k of this.byPlaylist.get(playlistId) ?? []) this.byKey.get(k)?.delete(playlistId);
    this.byPlaylist.delete(playlistId);
  }

  isIndexed(playlistId: string): boolean {
    return this.byPlaylist.has(playlistId);
  }

  /** playlistId -> how the song appears in it. */
  playlistsFor(t: Resource): Map<string, Entry> {
    const out = new Map<string, Entry>();
    for (const k of trackKeys(t)) {
      for (const [pid, entry] of this.byKey.get(k) ?? []) if (!out.has(pid)) out.set(pid, entry);
    }
    return out;
  }
}

/** Case/width/accent-insensitive text for in-playlist search (works for Japanese too). */
export function normalizeText(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;

/** Normalized words of a string: "Me or Sum (feat. Future)" -> "me or sum feat future" */
function words(s: string | undefined): string {
  return normalizeText(s ?? "")
    .replace(/['’`]/g, "") // "don't" -> "dont"
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * In-list search. Every word you type has to match the *start* of a word in
 * the title, artist or album ("me or sum" no longer matches every song with
 * "some" or "for" in it). Results where the whole phrase starts the title
 * come first, then phrase matches elsewhere, then the rest - each group in
 * the list's own order. Japanese/Chinese/Korean text (no spaces) falls back
 * to substring matching.
 */
export function filterTracks(tracks: Resource[], query: string): Resource[] {
  const phrase = words(query);
  const terms = phrase.split(" ").filter(Boolean);
  if (!terms.length) return tracks;
  const scored: { t: Resource; score: number; i: number }[] = [];
  tracks.forEach((t, i) => {
    const a = t.attributes ?? {};
    const title = words(a.name);
    const artist = words(a.artistName);
    const album = words(a.albumName);
    const hay = ` ${title} ${artist} ${album} `;
    const ok = terms.every((term) => (CJK.test(term) ? hay.includes(term) : hay.includes(` ${term}`)));
    if (!ok) return;
    const pre = phrase;
    const score = title.startsWith(pre)
      ? 0
      : artist.startsWith(pre) || album.startsWith(pre)
        ? 1
        : hay.includes(` ${pre}`) || (CJK.test(pre) && hay.includes(pre))
          ? 2
          : 3;
    scored.push({ t, score, i });
  });
  scored.sort((x, y) => x.score - y.score || x.i - y.i);
  return scored.map((x) => x.t);
}
