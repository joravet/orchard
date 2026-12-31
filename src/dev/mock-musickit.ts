/**
 * A fake MusicKit instance for `npm run dev:ui`. Implements just enough of the
 * API surface (paging, setQueue, events, a fake clock) to develop the UI in a
 * plain browser. Not used in the real app.
 */
import type { ApiPage, MKMediaItem, Resource } from "../ui/musickit/types";
import { socialRefusal } from "./social-rules";

const WORDS = "neon,river,glass,ember,velvet,static,golden,midnight,echo,paper,wild,silver,ocean,lantern,orbit,honey,thunder,quiet,electric,coral".split(",");
const ARTISTS = ["Lumen Fields", "The Night Ferries", "Kaia Moreno", "Solace Park", "Juniper & Co", "Atlas Hollow", "Mira Quell", "Dusk Arcade"];

let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const title = () => {
  const t = `${pick(WORDS)} ${pick(WORDS)}`;
  return t[0].toUpperCase() + t.slice(1);
};

let nextCatalog = 1_000_000;

function song(id: string, album: string, artist: string, n: number, playable = true): Resource {
  return {
    id,
    type: "library-songs",
    attributes: {
      name: title(),
      artistName: artist,
      albumName: album,
      trackNumber: n,
      discNumber: 1,
      durationInMillis: 120_000 + Math.floor(rand() * 180_000),
      dateAdded: new Date(Date.UTC(2016, 0, 1) + Math.floor(rand() * 3000) * 86_400_000).toISOString(),
      releaseDate: `${1970 + Math.floor(rand() * 56)}-0${1 + Math.floor(rand() * 9)}-15`,
      contentRating: rand() < 0.1 ? "explicit" : undefined,
      playParams: playable ? { id, kind: "song", isLibrary: true, catalogId: String(nextCatalog++) } : undefined,
    },
  };
}

const albums: Resource[] = Array.from({ length: 48 }, (_, i) => {
  const artist = pick(ARTISTS);
  const name = title();
  return {
    id: `l.album${i}`,
    type: "library-albums",
    attributes: { name, artistName: artist, trackCount: 10, releaseDate: `20${10 + (i % 15)}-01-01`, genreNames: ["Alternative"] },
  };
});
const albumTracks = new Map(albums.map((a, i) => [a.id, Array.from({ length: 10 }, (_, n) => song(`i.a${i}t${n}`, a.attributes!.name!, a.attributes!.artistName!, n + 1))]));

// The whole library: album songs + a big pool so an 11k playlist is possible.
const pool: Resource[] = Array.from({ length: 11_500 }, (_, n) => {
  const al = pick(albums);
  return song(`i.s${n}`, al.attributes!.name!, al.attributes!.artistName!, 1 + (n % 12), n % 37 !== 5);
});
let allSongs: Resource[] = [...[...albumTracks.values()].flat(), ...pool];
const songById = new Map(allSongs.map((s) => [s.id, s]));
const songByCatalog = new Map(allSongs.filter((s) => s.attributes?.playParams?.catalogId).map((s) => [s.attributes!.playParams!.catalogId!, s]));
const albumOfSong = (s: Resource) => albums.find((a) => a.attributes?.name === s.attributes?.albumName) ?? albums[0];

const now = () => new Date().toISOString();
const playlists: Resource[] = [
  ["Road Trip", 250],
  ["Late Night Focus", 42],
  ["Gym Rotation", 120],
  ["Sunday Morning", 18],
  ["Indie Discoveries", 75],
  ["All-Time Favorites", 333],
  ["Everything (11k)", 11_000],
  ["Empty Playlist", 0],
  ["Late Night Drives Through The City With The Windows Down (Extended)", 64],
].map(([name, count], i) => ({
  id: `p.pl${i}`,
  type: "library-playlists",
  attributes: {
    name: name as string,
    canEdit: true,
    lastModifiedDate: i === 3 ? "2026-12-29T13:00:00Z" : "2026-10-01T12:00:00Z",
    description: { standard: `A mock playlist with ${count} tracks.` },
  } as Resource["attributes"],
  _count: count,
})) as Resource[];
// Playlists share songs (from the pool), so a song can be in several.
const playlistTracks = new Map<string, Resource[]>(
  playlists.map((p) => {
    const count = (p as unknown as { _count: number })._count;
    const start = Math.floor(rand() * 400);
    return [p.id, pool.slice(start, start + count)];
  })
);
// Something for playlist cleanup to find in "Sunday Morning": an exact copy, the
// same song from another release, and two songs that are gone (one has a stand-in).
{
  const list = playlistTracks.get("p.pl3")!;
  const twin = (id: string, of: Resource, albumName: string, playable: boolean): Resource => {
    const r: Resource = { ...of, id, attributes: { ...of.attributes, albumName, playParams: playable ? { id, kind: "song", isLibrary: true, catalogId: String(nextCatalog++) } : undefined } };
    songById.set(id, r);
    return r;
  };
  const other = pool[5000].attributes?.playParams ? pool[5000] : pool[5001];
  const lost = twin("i.lost", other, "Lost Tapes", false);
  lost.attributes!.name = "Never Coming Back";
  list.push(list[4], twin("i.hits", list[2], "Greatest Hits", true), twin("i.gone", other, other.attributes!.albumName!, false), lost);
}
// Mock artist pictures: a plain SVG with a head-and-shoulders shape.
const portrait = (i: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="hsl(${(i * 47) % 360} 35% 32%)"/><circle cx="50" cy="40" r="17" fill="hsl(${(i * 47) % 360} 30% 68%)"/><ellipse cx="50" cy="92" rx="33" ry="30" fill="hsl(${(i * 47 + 40) % 360} 30% 55%)"/></svg>`)}`;
const EXTRA_ARTISTS = ["The Paper Lions", "Ångström", "88 Keys to Nowhere", "藤井 風", ...Array.from({ length: 640 }, () => title().replace(/ (.)/, (c) => c.toUpperCase()))];
// Library artists carry no picture of their own (like Apple); include=catalog
// adds the matched Apple Music artist. Every ninth has no match.
const artists: Resource[] = [...ARTISTS, ...EXTRA_ARTISTS].map((name, i) => ({ id: `r.ar${i}`, type: "library-artists", attributes: { name } }));
const withCatalogArtist = (a: Resource, i: number): Resource => ({
  ...a,
  relationships: { catalog: { data: i % 9 === 8 ? [] : [{ id: String(900 + i), type: "artists", attributes: { name: a.attributes?.name, artwork: { url: portrait(i) } } }] } },
});
const ratings = new Map<string, number>();

function touch(pid: string) {
  const p = playlists.find((x) => x.id === pid);
  if (p) (p.attributes as { lastModifiedDate?: string }).lastModifiedDate = now();
}

function page(items: Resource[], path: string, params: Record<string, unknown>, withTotal = true): ApiPage {
  const limit = Number(params.limit ?? 25);
  const offset = Number(params.offset ?? 0);
  // window.__mockGlitchOffset = 1100: the next request at that offset gets an
  // empty page once (like Apple answering one page of a fast load wrongly).
  // (window.__mockGlitchSticky = true keeps it failing every time.)
  const w = window as unknown as { __mockGlitchOffset?: number; __mockGlitchSticky?: boolean };
  if (w.__mockGlitchOffset === offset && offset > 0) {
    if (!w.__mockGlitchSticky) w.__mockGlitchOffset = undefined;
    return { data: [], meta: withTotal ? { total: items.length } : undefined };
  }
  const slice = items.slice(offset, offset + limit);
  const more = offset + limit < items.length;
  return {
    data: slice,
    next: more ? `${path}?offset=${offset + limit}` : undefined,
    meta: withTotal ? { total: items.length } : undefined,
  };
}

// ~250ms per request, like the real API. Sequential paging of an 11k playlist
// (110 pages) would take ~30s; parallel paging should take a few seconds.
/** A looping stereo test tone (~ -20 LUFS) as a WAV data URL. */
let mockAudioEl: HTMLAudioElement | null = null;
function mockAudio(): HTMLAudioElement {
  if (mockAudioEl) return mockAudioEl;
  const rate = 48000;
  const n = rate; // 1 second, looped
  const buf = new ArrayBuffer(44 + n * 4);
  const v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 4, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 4, true);
  v.setUint16(32, 4, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    const x = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 0.1 * 32767);
    v.setInt16(44 + i * 4, x, true);
    v.setInt16(46 + i * 4, x, true);
  }
  let bin = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  mockAudioEl = new Audio(`data:audio/wav;base64,${btoa(bin)}`);
  mockAudioEl.loop = true;
  return mockAudioEl;
}

const delay = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 180 + rand() * 140));


// ---------------------------------------------------------------------------
// Catalog (everything on "Apple Music", not just the library)
// ---------------------------------------------------------------------------

const toCatalogSong = (s: Resource): Resource => {
  const cid = s.attributes?.playParams?.catalogId ?? s.id;
  return { ...s, id: cid, type: "songs", attributes: { ...s.attributes, playParams: { id: cid, kind: "song" } } };
};
const catArtists: Resource[] = ARTISTS.map((name, i) => ({
  id: String(900 + i),
  type: "artists",
  attributes: {
    name,
    genreNames: ["Alternative", "Indie Pop"],
    origin: "Los Angeles, CA",
    bornOrFormed: "2014",
    artistBio: `${name} is a mock artist used to develop Orchard. Their records blend <i>dream pop</i> and indie rock.`,
  },
}));
const catArtistByName = new Map(catArtists.map((a) => [a.attributes!.name!, a]));
const catAlbums: Resource[] = albums.map((al, i) => ({
  id: String(800_000 + i),
  type: "albums",
  attributes: {
    name: al.attributes!.name,
    artistName: al.attributes!.artistName,
    releaseDate: `20${10 + (i % 16)}-0${1 + (i % 9)}-1${i % 10}`,
    isSingle: i % 5 === 0,
    trackCount: 10,
    genreNames: ["Alternative"],
    recordLabel: "Orchard Test Records",
    copyright: `℗ 20${10 + (i % 16)} Orchard Test Records`,
    playParams: { id: String(800_000 + i), kind: "album" },
  },
  relationships: { artists: { data: [catArtistByName.get(al.attributes!.artistName!)!].filter(Boolean) } },
}));
const catAlbumTracks = new Map(catAlbums.map((a, i) => [a.id, (albumTracks.get(albums[i].id) ?? []).map(toCatalogSong)]));
// Fresh releases (for the "New from your artists" scan): two this week, one too old.
{
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  [
    [ARTISTS[0], "Brand New Single", 2, true],
    [ARTISTS[3], "Fresh Album", 4, false],
    [ARTISTS[1], "Older Single", 15, true],
  ].forEach(([artist, name, ago, single], i) => {
    const id = String(810_000 + i);
    catAlbums.push({
      id,
      type: "albums",
      attributes: { name: name as string, artistName: artist as string, releaseDate: day(ago as number), isSingle: single as boolean, trackCount: single ? 1 : 10, playParams: { id, kind: "album" } },
      relationships: { artists: { data: [catArtistByName.get(artist as string)!] } },
    });
    catAlbumTracks.set(id, pool.slice(900 + i * 10, 901 + i * 10 + (single ? 0 : 9)).map(toCatalogSong));
  });
}

/** Mock lyrics: even catalog ids get word-timed TTML, multiples of 3 line-timed. */
function mockTTML(s: Resource, words: boolean, extras = false): string {
  const dur = (s.attributes?.durationInMillis ?? 180_000) / 1000;
  const lines: string[] = [];
  for (let i = 0, t = 4; t < dur - 6 && i < 40; i++, t += 5.5) {
    const ws = [title(), title(), title()].join(" ").split(" ");
    if (words) {
      const step = 4.6 / ws.length;
      const spans = ws.map((w, j) => `<span begin="${(t + j * step).toFixed(2)}" end="${(t + (j + 1) * step).toFixed(2)}">${w}</span>`).join(" ");
      lines.push(`<p begin="${t.toFixed(2)}" end="${(t + 4.8).toFixed(2)}" itunes:key="L${i + 1}">${spans}</p>`);
    } else lines.push(`<p begin="${t.toFixed(2)}" end="${(t + 4.8).toFixed(2)}">${ws.join(" ")}</p>`);
  }
  const block = (kind: string, say: string) => `<${kind}s><${kind} xml:lang="en-US">${lines.map((_, i) => `<text for="L${i + 1}">${say} ${i + 1}, a little longer than the line above it</text>`).join("")}</${kind}></${kind}s>`;
  const extra = extras ? block("translation", "Translated line") + block("transliteration", "romaji no gyou") : "";
  // Credits the way Apple's TTML carries them (shown as "Written by" after the last line).
  const credits = `<head><metadata><iTunesMetadata><songwriters><songwriter>${s.attributes?.artistName ?? "Unknown"}</songwriter><songwriter>Noel Hogan</songwriter></songwriters>${extra}</iTunesMetadata></metadata></head>`;
  return `<tt xmlns="http://www.w3.org/ns/ttml">${credits}<body><div>${lines.join("")}</div></body></tt>`;
}
const catPlaylists: Resource[] = ["Indie Essentials", "Chill Mix", "Today's Hits"].map((name, i) => ({
  id: `pl.cat${i}`,
  type: "playlists",
  attributes: { name, curatorName: "Apple Music", playParams: { id: `pl.cat${i}`, kind: "playlist" }, lastModifiedDate: "2026-10-01T00:00:00Z" },
}));
const catPlaylistTracks = new Map(catPlaylists.map((p, i) => [p.id, pool.slice(500 + i * 60, 560 + i * 60).filter((s) => s.attributes?.playParams).map(toCatalogSong)]));
const libraryAdds = new Set<string>();

function artistViews(artist: Resource): Record<string, Resource[]> {
  const name = artist.attributes!.name!;
  const mine = catAlbums.filter((a) => a.attributes?.artistName === name);
  const songs = allSongs.filter((s) => s.attributes?.artistName === name && s.attributes?.playParams).slice(0, 20).map(toCatalogSong);
  return {
    "latest-release": mine.slice(-1),
    "top-songs": songs,
    "full-albums": mine.filter((a) => !a.attributes?.isSingle),
    singles: mine.filter((a) => a.attributes?.isSingle),
    "appears-on-albums": catAlbums.filter((a) => a.attributes?.artistName !== name).slice(0, 5),
    "featured-playlists": catPlaylists,
    "similar-artists": catArtists.filter((a) => a.id !== artist.id),
  };
}

function catalogGet(path: string, params: Record<string, unknown>): ApiPage | undefined {
  let m: RegExpMatchArray | null;
  if ((m = path.match(/^\/v1\/catalog\/\w+\/search$/))) {
    const term = String(params.term ?? "").toLowerCase();
    const hit = (r: Resource) => `${r.attributes?.name ?? ""} ${r.attributes?.artistName ?? ""}`.toLowerCase().includes(term);
    const limit = Number(params.limit ?? 25);
    const songs = allSongs.filter((s) => s.attributes?.playParams && hit(s)).slice(0, limit).map(toCatalogSong);
    const albumsHit = catAlbums.filter(hit).slice(0, limit);
    const artistsHit = catArtists.filter(hit).slice(0, limit);
    const playlistsHit = catPlaylists.filter(hit).slice(0, limit);
    const top = [artistsHit[0], songs[0], albumsHit[0], songs[1], playlistsHit[0]].filter(Boolean) as Resource[];
    return {
      results: {
        top: params.with ? { data: top } : undefined,
        songs: { data: songs },
        albums: { data: albumsHit },
        artists: { data: artistsHit },
        playlists: { data: playlistsHit },
      },
    };
  }
  if ((m = path.match(/^\/v1\/catalog\/(\w+)\/artists$/)) && params.ids && params.views) {
    return { data: String(params.ids).split(",").flatMap((id) => catalogGet(`/v1/catalog/${m![1]}/artists/${id}`, { views: params.views })?.data ?? []) };
  }
  if ((m = path.match(/^\/v1\/catalog\/\w+\/artists\/(\d+)$/))) {
    const artist = catArtists.find((a) => a.id === m![1]);
    if (!artist) throw Object.assign(new Error("404"), { status: 404 });
    const views = artistViews(artist);
    return {
      data: [
        {
          ...artist,
          views: Object.fromEntries(
            Object.entries(views).map(([k, v]) => [k, { attributes: { title: k }, data: v.slice(0, 10), next: v.length > 10 ? `${path}/view/${k}?offset=10` : undefined }])
          ),
        },
      ],
    };
  }
  if ((m = path.match(/^\/v1\/catalog\/\w+\/artists\/(\d+)\/view\/([\w-]+)$/))) {
    const artist = catArtists.find((a) => a.id === m![1]);
    return page(artist ? artistViews(artist)[m[2]] ?? [] : [], path, params);
  }
  if ((m = path.match(/^\/v1\/catalog\/\w+\/songs\/(\d+)\/(syllable-lyrics|lyrics)$/))) {
    const s = songByCatalog.get(m[1]);
    const n = Number(m[1]);
    const ok = s && (m[2] === "syllable-lyrics" ? n % 2 === 0 : n % 3 === 0);
    if (!ok) throw Object.assign(new Error("404"), { status: 404 });
    return { data: [{ id: m[1], type: "lyrics", attributes: (params.extend === "ttmlLocalizations" ? { ttmlLocalizations: mockTTML(s!, m[2] === "syllable-lyrics", n % 4 === 0) } : { ttml: mockTTML(s!, m[2] === "syllable-lyrics") }) as never }] };
  }
  if (/^\/v1\/catalog\/\w+\/songs$/.test(path) && params.ids) {
    const ids = String(params.ids).split(",");
    return {
      data: ids
        .map((id) => songByCatalog.get(id))
        .filter((x): x is Resource => !!x)
        .map((sng) => ({
          ...toCatalogSong(sng),
          relationships: {
            artists: {
              data: (sng.attributes?.artistName ?? "")
                .split(/\s*(?:,|&|feat\.)\s*/)
                .map((n) => catArtistByName.get(n.trim()))
                .filter((x): x is Resource => !!x),
            },
          },
        })),
    };
  }
  if (/^\/v1\/catalog\/\w+\/albums$/.test(path) && params.ids) {
    const ids = String(params.ids).split(",");
    return {
      data: catAlbums
        .filter((al) => ids.includes(al.id))
        .map((al) => ({ ...al, relationships: { ...al.relationships, tracks: { data: catAlbumTracks.get(al.id) ?? [] } } })),
    };
  }
  if ((m = path.match(/^\/v1\/catalog\/\w+\/albums\/(\d+)$/))) {
    const al = catAlbums.find((a) => a.id === m![1]);
    if (!al) throw Object.assign(new Error("404"), { status: 404 });
    const lib = params.relate ? { library: { data: libraryAdds.has(al.id) ? [{ id: "l.x", type: "library-albums" }] : [] } } : {};
    // Like Apple: meta[albums:tracks]=popularity adds a 0-1 score per track.
    const pop = params["meta[albums:tracks]"]
      ? { tracks: { data: (catAlbumTracks.get(al.id) ?? []).map((t, i) => ({ ...t, meta: { popularity: [0.92, 0.41, 0.77, 0.3][i % 4] } })) } }
      : {};
    return { data: [{ ...al, relationships: { ...al.relationships, ...lib, ...pop } }] };
  }
  if ((m = path.match(/^\/v1\/catalog\/\w+\/albums\/(\d+)\/tracks$/))) return page(catAlbumTracks.get(m[1]) ?? [], path, params);
  if ((m = path.match(/^\/v1\/catalog\/\w+\/playlists\/(pl\.[\w]+)$/))) {
    const pl = catPlaylists.find((p) => p.id === m![1]);
    if (!pl) throw Object.assign(new Error("404"), { status: 404 });
    return { data: [{ ...pl, relationships: params.relate ? { library: { data: libraryAdds.has(pl.id) ? [{ id: "p.x", type: "library-playlists" }] : [] } } : undefined }] };
  }
  if ((m = path.match(/^\/v1\/catalog\/\w+\/playlists\/(pl\.[\w]+)\/tracks$/))) return page(catPlaylistTracks.get(m[1]) ?? [], path, params);
  if ((m = path.match(/^\/v1\/me\/library\/artists\/(r\.[\w]+)\/catalog$/))) {
    const name = artists.find((a) => a.id === m![1])?.attributes?.name;
    return { data: name && catArtistByName.get(name) ? [catArtistByName.get(name)!] : [] };
  }
  return undefined;
}

type Ref = { id: string; type: string };
const resolveRef = (r: Ref): Resource | undefined => (r.type === "songs" ? songByCatalog.get(r.id) : songById.get(r.id));

/** Writes: playlist add/remove/create, library removal, ratings. */
function write(method: string, path: string, params: Record<string, unknown>, body: unknown): ApiPage {
  let m: RegExpMatchArray | null;
  const b = (body ?? {}) as { data?: Ref[]; attributes?: { name?: string; value?: number }; relationships?: { tracks?: { data?: Ref[] } } };
  if ((m = path.match(/^\/v1\/me\/library\/playlists\/([^/]+)\/tracks$/))) {
    const list = playlistTracks.get(m[1]) ?? [];
    if (method === "PUT") {
      const next = (b.data ?? []).map(resolveRef);
      if (next.some((x) => !x)) throw Object.assign(new Error("400 bad track ref"), { status: 400 });
      playlistTracks.set(m[1], next as Resource[]);
      touch(m[1]);
      return {};
    }
    if (method === "POST") {
      for (const r of b.data ?? []) {
        const s = resolveRef(r);
        if (s) list.push(s);
      }
    } else if (method === "DELETE") {
      const id = String(params["ids[library-songs]"] ?? "");
      // Like Apple: a catalog id here fails with a 500.
      if (/^\d+$/.test(id)) throw Object.assign(new Error('500 {"errors":[{"title":"Upstream Service Error","detail":"Unable to delete tracks"}]}'), { status: 500 });
      const before = list.length;
      playlistTracks.set(m[1], list.filter((t) => t.id !== id));
      if (playlistTracks.get(m[1])!.length === before) throw Object.assign(new Error("404 not in playlist"), { status: 404 });
      touch(m[1]);
      return {};
    }
    playlistTracks.set(m[1], list);
    touch(m[1]);
    return {};
  }
  if ((m = path.match(/^\/v1\/me\/library\/(albums|playlists)\/([^/]+)$/)) && method === "DELETE") {
    libraryAdds.clear();
    return {};
  }
  if (path === "/v1/me/library/playlists" && method === "POST") {
    const id = `p.new${Date.now()}`;
    const p: Resource = { id, type: "library-playlists", attributes: { name: b.attributes?.name, canEdit: true, lastModifiedDate: now() } as Resource["attributes"] };
    playlists.push(p);
    playlistTracks.set(id, (b.relationships?.tracks?.data ?? []).map(resolveRef).filter(Boolean) as Resource[]);
    return { data: [p] };
  }
  if ((m = path.match(/^\/v1\/me\/library\/songs\/([^/]+)$/)) && method === "DELETE") {
    allSongs = allSongs.filter((s) => s.id !== m![1]);
    for (const [pid, list] of playlistTracks) {
      const next = list.filter((t) => t.id !== m![1]);
      if (next.length !== list.length) {
        playlistTracks.set(pid, next);
        touch(pid);
      }
    }
    return {};
  }
  if (path === "/v1/me/library" && method === "POST") {
    for (const [k, v] of Object.entries(params)) if (k.startsWith("ids[")) String(v).split(",").forEach((id) => libraryAdds.add(id));
    return {};
  }
  if ((m = path.match(/^\/v1\/me\/ratings\/(songs|library-songs)\/([^/]+)$/))) {
    if (method === "PUT") ratings.set(m[2], b.attributes?.value ?? 0);
    if (method === "DELETE") ratings.delete(m[2]);
    return {};
  }
  throw new Error(`[mock] unhandled ${method} ${path}`);
}

// --- Social profiles (Friends). Refuses what Apple refuses (see social-rules.ts). ---
// window.__mockNoSocial = true: an account with no profile.
// window.__mockSocialSignAll = true: every include needs a signature (worst case).
// window.__mockSocialNoList = true: your lists answer without any data.
// window.__mockSocialSigned = true: requests count as signed, so follow requests load.
type MockProfile = { id: string; name: string; handle: string; isPrivate?: boolean; listening: Resource[]; shared: Resource[] };
const socialPeople: MockProfile[] = [
  { id: "sp.mia", name: "Mia Torres", handle: "miat", listening: [albums[3], albums[8], playlists[1]], shared: [catPlaylists[0]] },
  { id: "sp.dev", name: "Dev Patel", handle: "devp", listening: [albums[12], albums[3], albums[20]], shared: [] },
  { id: "sp.sam", name: "Sam Okafor", handle: "samo", listening: [albums[5]], shared: [catPlaylists[1], catPlaylists[2]] },
  { id: "sp.lee", name: "Lee Park", handle: "leepark", isPrivate: true, listening: [albums[9]], shared: [] },
  { id: "sp.ana", name: "Ana Lima", handle: "analima", listening: [albums[2]], shared: [] },
];
const socialMe = { id: "sp.me", name: "Jackson", handle: "jackson" };
const socialFollowing = new Set(["sp.mia", "sp.dev", "sp.sam"]);
const socialPending = new Set(["sp.ana"]);
const socialFollowers = new Set(["sp.mia", "sp.sam"]);
/** Private profiles you asked to follow (Apple keeps these pending until they accept). */
const socialRequested = new Set<string>();
const personRes = (p: MockProfile, full: boolean, state: string): Resource => ({
  id: p.id,
  type: "social-profiles",
  attributes: { name: p.name, handle: p.handle, isPrivate: !!p.isPrivate, followState: state } as never,
  relationships: full
    ? {
        "listening-to": { data: p.isPrivate && state !== "following" ? [] : p.listening },
        "shared-playlists": { data: p.isPrivate && state !== "following" ? [] : p.shared },
        followers: { data: [], meta: { total: 12 } } as never,
        followees: { data: [], meta: { total: 7 } } as never,
      }
    : undefined,
});
const stateOf = (id: string) => (id === socialMe.id ? "self" : socialFollowing.has(id) ? "following" : socialRequested.has(id) ? "requested" : "notFollowing");
function socialMock(method: string, path: string, params: Record<string, unknown>, body: { data?: { id: string }[] } | undefined): ApiPage | undefined {
  if (!path.startsWith("/v1/me/social") && !path.startsWith("/v1/social/")) return undefined;
  if ((window as unknown as { __mockNoSocial?: boolean }).__mockNoSocial) throw Object.assign(new Error("404"), { status: 404 });
  const ids = (body?.data ?? []).map((x) => x.id);
  if (method !== "GET") {
    if (path === "/v1/me/social/profile/followees")
      ids.forEach((id) => {
        if (method === "POST") (socialPeople.find((p) => p.id === id)?.isPrivate ? socialRequested : socialFollowing).add(id);
        else (socialFollowing.delete(id), socialRequested.delete(id));
      });
    else if (path === "/v1/me/social/profile/followers" && method === "POST") ids.forEach((id) => (socialPending.delete(id), socialFollowers.add(id)));
    else if (path === "/v1/me/social/profile/pending-followers" && method === "DELETE") ids.forEach((id) => socialPending.delete(id));
    return {};
  }
  const byId = (id: string) => socialPeople.find((p) => p.id === id);
  const lists: Record<string, Set<string>> = { "/v1/me/social/profile/followees": socialFollowing, "/v1/me/social/profile/followers": socialFollowers, "/v1/me/social/profile/pending-followers": socialPending };
  if (lists[path] && (window as unknown as { __mockSocialNoList?: boolean }).__mockSocialNoList) return { meta: {} };
  if (lists[path]) return { data: [...lists[path]].map((id) => personRes(byId(id)!, false, stateOf(id))) };
  if (path === "/v1/me/social/profile") {
    return {
      data: [
        {
          id: socialMe.id,
          type: "social-profiles",
          attributes: { name: socialMe.name, handle: socialMe.handle, followState: "self" } as never,
        },
      ],
    };
  }
  if (/^\/v1\/social\/\w+\/social-profiles$/.test(path)) {
    const wanted = String(params.ids ?? "").split(",").filter(Boolean);
    const out = wanted.map((id) => (id === socialMe.id ? { ...personRes({ ...socialMe, listening: [albums[1]], shared: [] }, true, "self") } : byId(id) ? personRes(byId(id)!, true, stateOf(id)) : null));
    return { data: out.filter((x): x is Resource => !!x) };
  }
  if (/^\/v1\/social\/\w+\/search$/.test(path)) {
    const q = String(params.term ?? "").toLowerCase().replace(/^@/, "");
    const hits = socialPeople.filter((p) => p.name.toLowerCase().includes(q) || p.handle.includes(q)).map((p) => personRes(p, false, stateOf(p.id)));
    // Grouped like the real search ("serverBubbles"), so the app has to dig the profiles out.
    return { results: { top: { data: hits.slice(0, 2) }, "social-profiles": { data: hits } } as never };
  }
  throw Object.assign(new Error("404"), { status: 404 });
}

async function music(path: string, params: Record<string, unknown> = {}, options?: { fetchOptions?: { method?: string; body?: string } }): Promise<{ data: ApiPage }> {
  const method = options?.fetchOptions?.method ?? "GET";
  // window.__mockApiFail = { "/v1/me/library": 403 }: paths starting with a key
  // fail the way MusicKit 2646.9.0 does it: resolved (not thrown), with status + errors.
  // (Or localStorage "mock.apiFail" with the same JSON, to fail from startup.)
  const fails = (window as unknown as { __mockApiFail?: Record<string, number> }).__mockApiFail ?? JSON.parse(localStorage.getItem("mock.apiFail") || "{}");
  const failing = Object.entries(fails).find(([prefix]) => path.startsWith(prefix));
  if (failing) {
    const status = failing[1];
    const errors = [{ status: String(status), code: `${status}00`, title: status === 403 ? "Forbidden" : status === 404 ? "Resource Not Found" : "Error" }];
    return delay({ url: `https://amp-api.music.apple.com${path}`, status, statusText: "", errors, data: { errors } } as unknown as { data: ApiPage });
  }
  const mockFlags = window as unknown as { __mockSocialSigned?: boolean; __mockSocialSignAll?: boolean };
  const refusal = method === "GET" && /^\/v1\/(me\/)?social\//.test(path) && !mockFlags.__mockSocialSigned ? socialRefusal(path, params, { signAll: mockFlags.__mockSocialSignAll }) : null;
  if (refusal) {
    const errors = [{ ...refusal, status: String(refusal.status) }];
    return delay({ url: `https://amp-api.music.apple.com${path}`, status: refusal.status, statusText: "", errors, data: { errors } } as unknown as { data: ApiPage });
  }
  const social = socialMock(method, path, params, options?.fetchOptions?.body ? JSON.parse(options.fetchOptions.body) : undefined);
  if (social) return delay({ data: social });
  if (method !== "GET") {
    const body = options?.fetchOptions?.body ? JSON.parse(options.fetchOptions.body) : undefined;
    return delay({ data: write(method, path, params, body) });
  }
  const fromCatalog = catalogGet(path, params);
  if (fromCatalog) return delay({ data: fromCatalog });
  let m: RegExpMatchArray | null;
  let result: ApiPage;
  if (path === "/v1/me/recent/played/tracks") result = page(allSongs.slice(0, 200), path, params);
  else if (path === "/v1/me/recent/played") result = { data: [...playlists.slice(0, 3), ...albums.slice(0, 7)] };
  else if (path === "/v1/me/library/recently-added") result = page(albums.slice(10, 40), path, params);
  else if (path === "/v1/me/library/playlists") result = page(playlists, path, params);
  else if ((m = path.match(/^\/v1\/me\/library\/playlists\/([^/]+)$/))) result = { data: playlists.filter((p) => p.id === m![1]).map((p) => ({ ...p, attributes: { ...p.attributes } })) };
  else if ((m = path.match(/^\/v1\/me\/library\/playlists\/([^/]+)\/tracks$/))) {
    const tracks = playlistTracks.get(m[1]) ?? [];
    if (!tracks.length) throw new Error("404 Not Found");
    // Like Apple (recorded on his Liked, Dec 2026): every page states the total.
    result = page(tracks, path, params);
  } else if ((m = path.match(/^\/v1\/me\/library\/albums\/([^/]+)$/))) result = { data: albums.filter((a) => a.id === m![1]) };
  else if ((m = path.match(/^\/v1\/me\/library\/albums\/([^/]+)\/tracks$/))) result = page(albumTracks.get(m[1]) ?? [], path, params);
  else if ((m = path.match(/^\/v1\/me\/library\/songs\/([^/]+)\/(albums|artists)$/))) {
    const s = songById.get(m[1]);
    if (!s) throw new Error("404");
    result = m[2] === "albums" ? { data: [albumOfSong(s)] } : { data: artists.filter((a) => a.attributes?.name === s.attributes?.artistName) };
  } else if ((m = path.match(/^\/v1\/catalog\/\w+\/songs\/(\d+)$/))) {
    const s = songByCatalog.get(m[1]);
    if (!s) throw new Error("404");
    const al = catAlbums.find((a) => a.attributes?.name === s.attributes?.albumName);
    result = {
      data: [
        {
          ...toCatalogSong(s),
          relationships: {
            albums: { data: al ? [al] : [] },
            // Every third song has a featured artist, to exercise the multi-artist menu.
            artists: {
              data: [
                catArtistByName.get(s.attributes?.artistName ?? ""),
                Number(m[1]) % 3 === 0 ? catArtists.find((a) => a.attributes?.name !== s.attributes?.artistName) : undefined,
              ].filter(Boolean) as Resource[],
            },
          },
        },
      ],
    };
  } else if ((m = path.match(/^\/v1\/me\/ratings\/(songs|library-songs)\/([^/]+)$/))) {
    const v = ratings.get(m[2]);
    if (v === undefined) throw Object.assign(new Error("404"), { status: 404 });
    result = { data: [{ id: m[2], type: "ratings", attributes: { value: v } as never }] };
  } else if (path === "/v1/me/library/songs") result = page(allSongs, path, params);
  else if (path === "/v1/me/library/albums") result = page(albums, path, params);
  else if (path === "/v1/me/library/artists") result = page(params.include === "catalog" ? artists.map(withCatalogArtist) : artists, path, params);
  else if ((m = path.match(/^\/v1\/me\/library\/artists\/([^/]+)$/))) result = { data: artists.filter((a) => a.id === m![1]) };
  else if ((m = path.match(/^\/v1\/me\/library\/artists\/([^/]+)\/albums$/))) {
    const name = artists.find((a) => a.id === m![1])?.attributes?.name;
    result = page(albums.filter((a) => a.attributes?.artistName === name), path, params);
  } else if (path.endsWith("/search")) {
    const term = String(params.term ?? "").toLowerCase();
    const hit = (r: Resource) => (r.attributes?.name ?? "").toLowerCase().includes(term);
    result = {
      results: {
        "library-songs": { data: allSongs.filter(hit).slice(0, 10) },
        "library-playlists": { data: playlists.filter(hit) },
        albums: { data: albums.filter(hit).slice(0, 12) },
      },
    };
  } else if (path.startsWith("/v1/me/music-summaries")) {
    result = mockSummary(path.split("/")[4] ?? "", params);
  } else {
    console.warn("[mock] unhandled", path, params);
    result = { data: [] };
  }
  return delay({ data: result });
}

/**
 * Listening stats, shaped like Apple's: the running month is a 404, a month's
 * "top-songs" is the year's list again, and monthly songs have no link.
 * window.__mockNoStats = true: an account without any.
 */
function mockSummary(id: string, params: Record<string, unknown>): ApiPage {
  const now = new Date();
  const Y = now.getFullYear();
  if ((window as unknown as { __mockNoStats?: boolean }).__mockNoStats) return { data: [] };
  if (!id) return { data: [{ id: `year-${Y}`, type: "music-summaries" }] };
  const [kind, y, m] = id.split("-");
  const month = Number(m);
  const first = Number(y) === Y ? 1 : 4;
  if (Number(y) < Y - 1 || (kind === "month" && (month < first || (Number(y) === Y && month > now.getMonth())))) throw Object.assign(new Error("404"), { status: 404 });
  const minutesOf = (n: number) => 6000 + ((n * 7919) % 8000);
  const until = Number(y) === Y ? now.getMonth() + 1 : 12;
  const minutes = kind === "month" ? minutesOf(month) : Array.from({ length: until - first + 1 }, (_, i) => minutesOf(first + i)).reduce((a, b) => a + b, 0);
  const from = new Date(Number(y), (kind === "month" ? month : first) - 1, 2).toISOString();
  const to = new Date(Number(y), (kind === "month" ? month : until) - 1, kind === "month" ? 26 : Math.max(1, now.getDate() - 1)).toISOString();
  const at = (i: number, top: number) => ({ firstPlayed: from, lastPlayed: to, playCount: Math.round(top / (1 + i * 0.12)), listenTimeInMinutes: Math.round((top * 4) / (1 + i * 0.12)) });
  const pick = kind === "month" ? month * 40 : 0;
  const songs = allSongs.filter((s) => s.attributes?.playParams).slice(pick, pick + 100).map((s) => s.attributes!.playParams!.catalogId!);
  const views: Record<string, unknown[]> = {
    "top-artists": catArtists.slice(0, 20).map((a, i) => ({ id: `a${i}`, type: "artist-period-summaries", attributes: at(i, kind === "month" ? 120 : 900), relationships: { artist: { data: [a] } } })),
    "top-albums": catAlbums.slice(0, 14).map((a, i) => ({ id: `l${i}`, type: "album-period-summaries", attributes: at(i, 60), relationships: { album: { data: [a] } } })),
    "top-genres": ["Hip-Hop", "Alternative", "Pop", "J-Pop", "Indie Rock", "R&B/Soul", "Rock", "Electronic"].map((genreName, i) => ({ id: `g${i}`, type: "genre-period-summaries", attributes: { ...at(i, 700), genreName } })),
    "top-songs": songs.map((s, i) => ({ id: btoa(`${id}-song-${s}`), type: "song-period-summaries", attributes: at(i, 52), relationships: { song: { data: [{ id: s, type: "songs" }] } } })),
    "top-songs-for-months": songs.slice(0, 30).map((s, i) => ({ id: btoa(`${id}-monthly-song-${s}`), type: "monthly-song-period-summaries", attributes: at(i, 23) })),
  };
  const asked = String(params.views ?? "").split(",").filter((v) => views[v] && !(kind === "year" && v === "top-songs-for-months"));
  return { data: [{ id, type: "music-summaries", attributes: { listenTimeInMinutes: minutes, uniqueSongCount: 2400, uniqueArtistCount: 700 }, views: Object.fromEntries(asked.map((v) => [v, { data: views[v] }])) } as unknown as Resource] };
}

// ---------------------------------------------------------------------------

export function createMockMusicKit() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const emit = (name: string) => listeners.get(name)?.forEach((cb) => cb({}));
  // Tests can fire any MusicKit event with a payload (e.g. a network error).
  (window as unknown as { __mockEmit?: (n: string, p: unknown) => void }).__mockEmit = (n, p) => listeners.get(n)?.forEach((cb) => cb(p));
  let clock: ReturnType<typeof setInterval> | undefined;

  const inst = {
    isAuthorized: localStorage.getItem("mock.auth") === "1",
    storefrontId: "us",
    playbackState: 0,
    isPlaying: false,
    _t: 0,
    // Like the real MusicKit: whole seconds only.
    get currentPlaybackTime() {
      return Math.floor(inst._t);
    },
    set currentPlaybackTime(v: number) {
      inst._t = v;
    },
    currentPlaybackDuration: 0,
    nowPlayingItem: null as MKMediaItem | null,
    queue: { items: [] as MKMediaItem[], position: -1, length: 0 },
    shuffleMode: 0,
    repeatMode: 0,
    volume: 1,
    api: { music },
    async authorize() {
      inst.isAuthorized = true;
      localStorage.setItem("mock.auth", "1");
      emit("authorizationStatusDidChange");
      return "mock-user-token";
    },
    async unauthorize() {
      inst.isAuthorized = false;
      localStorage.removeItem("mock.auth");
      emit("authorizationStatusDidChange");
    },
    async setQueue(opts: { items?: Resource[]; songs?: string[]; startWith?: number; startPlaying?: boolean }) {
      // Like Apple: some songs can be dropped (window.__mockDrop), and startWith
      // then points into the shorter list.
      const drop = (window as unknown as { __mockDrop?: number }).__mockDrop;
      let items: MKMediaItem[] = (opts.items ?? (opts.songs ?? []).map((id) => allSongs.find((s) => s.id === id) ?? { id, type: "songs" })).map(
        (r) => ({
          id: r.id,
          title: r.attributes?.name,
          artistName: r.attributes?.artistName,
          albumName: r.attributes?.albumName,
          playbackDuration: r.attributes?.durationInMillis,
          attributes: r.attributes,
        })
      );
      if (drop) items = items.filter((_, i) => i % drop !== drop - 1);
      // Like MusicKit v3: remove(index) emits queueItemsDidChange per call.
      const q = {
        items,
        // MusicKit's internal list (Orchard edits it in place). window.__mockNoInternalQueue
        // hides it, to test the slower fallback that reloads the queue.
        _queueItems: (window as unknown as { __mockNoInternalQueue?: boolean }).__mockNoInternalQueue ? undefined : items,
        position: -1,
        get length() {
          return q.items.length;
        },
        set length(_n: number) {
          /* follows the items */
        },
        remove(i: number) {
          q.items.splice(i, 1);
          emit("queueItemsDidChange");
        },
      };
      inst.queue = q as unknown as typeof inst.queue;
      emit("queueItemsDidChange");
      // window.__mockLazyStart: like real MusicKit sometimes, a queue loaded
      // with startPlaying:false has no "now playing" until play.
      if (opts.startPlaying === false && (window as unknown as { __mockLazyStart?: boolean }).__mockLazyStart) {
        inst.nowPlayingItem = null as unknown as typeof inst.nowPlayingItem;
        inst.queue.position = -1;
        emit("queueItemsDidChange");
        return;
      }
      await inst.changeToMediaAtIndex(opts.startWith ?? 0);
      if (opts.startPlaying === false) inst.pause();
    },
    async changeToMediaAtIndex(i: number) {
      if (i < 0 || i >= inst.queue.length) return;
      inst.queue.position = i;
      inst.nowPlayingItem = inst.queue.items[i];
      inst.currentPlaybackTime = 0;
      inst.currentPlaybackDuration = (inst.nowPlayingItem.playbackDuration ?? 180_000) / 1000;
      emit("queuePositionDidChange");
      emit("nowPlayingItemDidChange");
      emit("playbackDurationDidChange");
      await inst.play();
    },
    async play() {
      if (!inst.nowPlayingItem) return;
      // A real (generated) audio element, so the audio engine has something to process.
      void mockAudio().play().catch(() => {});
      inst.isPlaying = true;
      inst.playbackState = 2;
      emit("playbackStateDidChange");
      clearInterval(clock);
      clock = setInterval(() => {
        inst._t += 0.25;
        emit("playbackTimeDidChange");
        // (Like the real player: a pause during the time event stops the auto-advance.)
        if (inst.isPlaying && inst._t >= inst.currentPlaybackDuration) void inst.skipToNextItem();
      }, 250);
    },
    pause() {
      mockAudio().pause();
      inst.isPlaying = false;
      inst.playbackState = 3;
      clearInterval(clock);
      emit("playbackStateDidChange");
    },
    stop() {
      inst.pause();
    },
    async skipToNextItem() {
      if (inst.queue.position < inst.queue.length - 1) await inst.changeToMediaAtIndex(inst.queue.position + 1);
      else if (inst.repeatMode === 2) await inst.changeToMediaAtIndex(0);
      else inst.pause();
    },
    async skipToPreviousItem() {
      await inst.changeToMediaAtIndex(Math.max(0, inst.queue.position - 1));
    },
    async seekToTime(t: number) {
      inst.currentPlaybackTime = t;
      emit("playbackTimeDidChange");
    },
    async playNext(opts: { items?: Resource[] }) {
      const r = opts.items?.[0];
      if (!r) return;
      inst.queue.items.splice(inst.queue.position + 1, 0, { id: r.id, title: r.attributes?.name, artistName: r.attributes?.artistName, attributes: r.attributes });
      inst.queue.length = inst.queue.items.length;
      emit("queueItemsDidChange");
    },
    async playLater(opts: { items?: Resource[] }) {
      if (!opts.items?.length) return;
      for (const r of opts.items) inst.queue.items.push({ id: r.id, title: r.attributes?.name, artistName: r.attributes?.artistName, attributes: r.attributes });
      inst.queue.length = inst.queue.items.length;
      emit("queueItemsDidChange");
    },
    addEventListener(name: string, cb: (e: unknown) => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(cb);
    },
    removeEventListener(name: string, cb: (e: unknown) => void) {
      listeners.get(name)?.delete(cb);
    },
  };
  return inst;
}
