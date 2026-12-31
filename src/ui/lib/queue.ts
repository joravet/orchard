/**
 * Pure helpers for queue building. No DOM / MusicKit access so they can be
 * unit-tested with `npm test`.
 */
import type { Resource } from "../musickit/types";

/** A track is playable if Apple gave it playParams (greyed-out tracks have none). */
export function isPlayable(track: Resource): boolean {
  return !!track.attributes?.playParams?.id;
}

/**
 * Filters unplayable tracks out while keeping the user's chosen start track.
 * Returns the playable list and where the chosen track landed in it.
 */
export function preparePlayable(tracks: Resource[], startIndex: number): { list: Resource[]; start: number } {
  const chosen = tracks[startIndex];
  const list = tracks.filter(isPlayable);
  let start = chosen ? list.indexOf(chosen) : 0;
  if (start < 0) {
    // The chosen track is unplayable: start from the next playable one after it.
    const after = tracks.slice(startIndex + 1).find(isPlayable);
    start = after ? list.indexOf(after) : 0;
  }
  return { list, start: Math.max(0, start) };
}

/** Fisher-Yates shuffle that keeps `first` (if given) at position 0. */
export function shuffleKeepFirst<T>(items: T[], first?: T, random: () => number = Math.random): T[] {
  const rest = first === undefined ? [...items] : items.filter((x) => x !== first);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return first === undefined ? rest : [first, ...rest];
}

/** A copy of the list with one item moved: `to` is the gap it lands in, counted before it's taken out. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, x);
  return out;
}

/** The id MusicKit should receive for a song: library id if in library, else catalog id. */
export function songId(track: Resource): string {
  return track.attributes?.playParams?.id ?? track.id;
}

/** Splits an Apple Music API `next` link ("/v1/...?offset=100") into path + params. */
export function splitNext(next: string): { path: string; params: Record<string, string> } {
  const url = new URL(next, "https://api.music.apple.com");
  // Requests carry your sign-in: only ever a path on Apple's API, never "//another.host".
  if (url.pathname.startsWith("//")) throw new Error("Unexpected next page link from Apple Music");
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  return { path: url.pathname, params };
}

/** Fills an artwork url template like ".../{w}x{h}bb.{f}". */
export function artworkUrl(template: string | undefined, size: number): string | undefined {
  if (!template) return undefined;
  const px = String(Math.round(size));
  return template
    .replace("{w}", px)
    .replace("{h}", px)
    .replace("{c}", "bb")
    .replace("{f}", "webp");
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function formatTotal(ms: number): string {
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** Fills an artwork template with a specific width/height (banners). */
export function artworkUrlSized(template: string | undefined, w: number, h: number, crop = "bb"): string | undefined {
  if (!template) return undefined;
  return template
    .replace("{w}", String(Math.round(w)))
    .replace("{h}", String(Math.round(h)))
    .replace("{c}", crop)
    .replace("{f}", "webp");
}
