/** Last.fm scrobbling rules (pure, tested). https://www.last.fm/api/scrobbling */

/** A track counts once it's over 30 s and you've listened to half of it, or 4 minutes. */
export function scrobbleThreshold(durationSec: number): number | null {
  if (!durationSec || durationSec <= 30) return null;
  return Math.min(durationSec / 2, 240);
}

/**
 * Listening time from successive (time, playing) samples: only normal
 * forward progress counts (seeking ahead doesn't).
 */
export function addListened(prev: number, lastPos: number | null, pos: number, playing: boolean): number {
  if (!playing || lastPos === null) return prev;
  const d = pos - lastPos;
  return d > 0 && d < 2.5 ? prev + d : prev;
}

/** "Artist A & Artist B" -> "Artist A" for the artist field when there's an album artist. */
export function mainArtist(artist: string): string {
  return artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\bwith\b)\s*/i)[0]?.trim() || artist;
}
