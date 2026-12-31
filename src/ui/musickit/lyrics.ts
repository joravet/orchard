/**
 * Lyrics lookup, in the same spirit as Cider: Apple Music first, then an
 * outside source.
 *
 *   1. Apple Music word-by-word ("syllable-lyrics", what Apple Music's own
 *      karaoke-style lyrics use)
 *   2. Apple Music line-by-line ("lyrics")
 *   3. LRCLIB (lrclib.net) - free, open lyrics database, synced LRC
 *   4. LRCLIB plain (unsynced) text
 */
import { api, storefront } from "./bridge";
import { catalogIdOf } from "../lib/ids";
import { parseLRC, parseTTML, plainLyrics, splitComposers, type Lyrics } from "../lib/lyrics-parse";
import { native } from "../native";
import type { Resource } from "./types";

const cache = new Map<string, Lyrics | null>();
const log = (...a: unknown[]) => console.log("%c[orchard] lyrics", "color:#ff375f", ...a);

type Meta = { title: string; artist: string; album: string; durationSec: number };

export async function getLyrics(track: Resource): Promise<Lyrics | null> {
  const key = track.id;
  if (cache.has(key)) return cache.get(key)!;
  const a = track.attributes ?? {};
  const meta: Meta = {
    title: a.name ?? "",
    artist: a.artistName ?? "",
    album: a.albumName ?? "",
    durationSec: Math.round((a.durationInMillis ?? 0) / 1000),
  };
  let result = (await fromSidecar(track)) ?? (await fromApple(track)) ?? (await fromLrclib(meta));
  // No credits in the lyrics themselves (LRCLIB, some Apple songs): use the song's composer field.
  if (result && !result.writers?.length) {
    const writers = splitComposers((a as { composerName?: string }).composerName);
    if (writers.length) result = { ...result, writers };
  }
  cache.set(key, result);
  log(result ? `found (${result.source}, ${result.sync}-synced, ${result.lines.length} lines)` : "none found", meta.title);
  return result;
}

/** Local files: a "song.lrc" next to "song.flac" wins. */
async function fromSidecar(track: Resource): Promise<Lyrics | null> {
  if (track.type !== "local-songs" || !track.href || !native.local) return null;
  try {
    const text = await native.local.lrc(track.href);
    return text ? (parseLRC(text, "Local .lrc") ?? plainLyrics(text, "Local .lrc")) : null;
  } catch {
    return null;
  }
}

async function fromApple(track: Resource): Promise<Lyrics | null> {
  const id = catalogIdOf(track);
  if (!id) return null;
  // First with the romanized and translated lines, which only the word-by-word version has.
  const tries = [
    ["syllable-lyrics", { "l[lyrics]": "en-US", "l[script]": "en-Latn", extend: "ttmlLocalizations" }],
    ["syllable-lyrics", {}],
    ["lyrics", {}],
  ] as const;
  for (const [kind, params] of tries) {
    try {
      const page = await api(`/v1/catalog/${storefront()}/songs/${id}/${kind}`, params);
      const a = page.data?.[0]?.attributes as { ttml?: string; ttmlLocalizations?: string } | undefined;
      const ttml = a?.ttmlLocalizations || a?.ttml;
      const parsed = ttml ? parseTTML(ttml, "Apple Music") : null;
      if (parsed?.lines.length) return parsed;
    } catch {
      /* not available for this song / storefront */
    }
  }
  return null;
}

type LrclibRecord = { trackName?: string; artistName?: string; duration?: number; syncedLyrics?: string | null; plainLyrics?: string | null; instrumental?: boolean };

async function lrclib(endpoint: "get" | "search", params: Record<string, string | number>): Promise<unknown> {
  const res = await native.lrclib(endpoint, params);
  if (res.status !== 200 || !res.body) return null;
  try {
    return JSON.parse(res.body);
  } catch {
    return null;
  }
}

const clean = (s: string) =>
  s
    .slice(0, 500)
    .replace(/\s*[([](feat\.?|ft\.?|with)\s[^)\]]*[)\]]/gi, "")
    .replace(/\s*-\s*(single|ep|remaster(ed)?( \d{4})?)$/i, "")
    .trim();

async function fromLrclib(m: Meta): Promise<Lyrics | null> {
  if (!m.title || !m.artist) return null;
  const firstArtist = m.artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0];
  const toLyrics = (r: LrclibRecord | null): Lyrics | null => {
    if (!r) return null;
    if (r.syncedLyrics) return parseLRC(r.syncedLyrics, "LRCLIB");
    if (r.plainLyrics) return plainLyrics(r.plainLyrics, "LRCLIB");
    return null;
  };
  try {
    // Exact match by title/artist/album/duration first.
    const exact = (await lrclib("get", {
      track_name: clean(m.title),
      artist_name: firstArtist,
      album_name: clean(m.album),
      ...(m.durationSec ? { duration: m.durationSec } : {}),
    })) as LrclibRecord | null;
    const got = toLyrics(exact);
    if (got && exact?.syncedLyrics) return got;

    // Then search and pick the closest duration, preferring synced lyrics.
    const results = ((await lrclib("search", { track_name: clean(m.title), artist_name: firstArtist })) ?? []) as LrclibRecord[];
    const ranked = results
      .filter((r) => r.syncedLyrics || r.plainLyrics)
      .sort((x, y) => {
        const dx = Math.abs((x.duration ?? 0) - m.durationSec);
        const dy = Math.abs((y.duration ?? 0) - m.durationSec);
        return (y.syncedLyrics ? 1 : 0) - (x.syncedLyrics ? 1 : 0) || dx - dy;
      });
    const best = ranked.find((r) => !m.durationSec || !r.duration || Math.abs(r.duration - m.durationSec) <= 4) ?? null;
    return toLyrics(best) ?? got;
  } catch (err) {
    log("LRCLIB failed", err);
    return null;
  }
}
