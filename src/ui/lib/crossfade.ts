/**
 * Pure timing rules for true (overlapping) crossfades.
 *
 * How a crossfade runs (state/audio.ts does the work):
 *   1. PREP_SECONDS before the crossfade, a second player loads the song
 *      that's playing and lines up with it, silently.
 *   2. At the crossfade point the sound switches to the second player in a
 *      few milliseconds (same song, same spot: inaudible).
 *   3. The main player moves on to the next song and fades it in, while the
 *      second player fades out the end of the old one.
 */

/** Seconds before the crossfade starts that the second player begins lining up. */
export const PREP_SECONDS = 15;
/** Close enough (seconds) for an inaudible switch between the two players. */
export const ALIGN_TOLERANCE = 0.006;
/** A loaded second player is re-seeked when it is further off than this. */
export const COARSE_LIMIT = 0.15;
/** How far apart (seconds, either way) the sound measurement looks. More than COARSE_LIMIT. */
export const MEASURE_RANGE = 0.18;
/** The switch from the main player to the second one (seconds). */
export const SWAP_SECONDS = 0.03;

export type CrossfadeStep = "wait" | "prepare" | "swap" | "late";

/** What to do with `left` seconds of the song remaining and a `fade`-second crossfade. */
export function crossfadeStep(left: number, fade: number, prep = PREP_SECONDS): CrossfadeStep {
  if (left > fade + prep) return "wait";
  if (left > fade) return "prepare";
  if (left > 0.5) return "swap";
  return "late";
}

/** Is there still enough time to start lining up? (Loading and aligning take a few seconds.) */
export const canStartPrepare = (left: number, fade: number) => left > fade + 3 && left <= fade + PREP_SECONDS;

/**
 * Closing a gap with a short change of speed: the second player plays at
 * `rate` for `seconds` (ahead: slower, behind: faster), changing speed by
 * about `maxChange` at most (10% for the largest gaps).
 */
export function speedCorrection(offset: number, base = 1, maxChange = 0.04): { rate: number; seconds: number } {
  const seconds = Math.min(2, Math.max(0.4, Math.abs(offset) / maxChange));
  return { rate: base * (1 - offset / seconds), seconds };
}

/**
 * Coarse alignment: the second player lands `offset` seconds away from where
 * it was asked to (seeking takes time). Aim that much earlier next time.
 */
export const nextLead = (lead: number, offset: number) => Math.max(-1, Math.min(3, lead - offset));

/** Fade-out length for the old song on the second player: the whole crossfade, unless the song ends first. */
export const tailFadeSeconds = (fade: number, tailLeft: number) => Math.max(0.3, Math.min(fade, tailLeft - 0.15));

/**
 * How far ahead the second player's sound is (seconds; negative = behind),
 * measured from the audio itself: both players play the same song, so their
 * signals match exactly at the true offset. (The positions media elements
 * report jitter by tens of milliseconds; this is sample-accurate.)
 *
 * `main` and `tail` are the latest samples from each player, read together.
 * Searches ±`maxLag` seconds; ties (repeating sounds) go to the lag nearest
 * `center` (the rough estimate). Returns null when it can't tell
 * (silence, or no clear match: e.g. while the second player's speed is being
 * nudged, which reshapes its waveform).
 */
export function measureLag(main: Float32Array, tail: Float32Array, sampleRate: number, maxLag = MEASURE_RANGE, center = 0): { lag: number; score: number } | null {
  const n = Math.min(main.length, tail.length);
  // The window must fit with the largest lag on either side.
  const maxL = Math.min(Math.floor(maxLag * sampleRate), Math.floor((n - 2048) / 2));
  const c = Math.max(-maxL, Math.min(maxL, Math.round(center * sampleRate)));
  const w = Math.min(8192, n - 2 * maxL);
  if (w < 2048) return null;
  const start = maxL;
  // Window of the second player's sound, compared with the main player's shifted by each lag.
  let te = 0;
  for (let i = start; i < start + w; i++) te += tail[i] * tail[i];
  if (te / w < 1e-7) return null; // silence
  const ncc = (lag: number, step: number) => {
    let dot = 0;
    let me = 0;
    for (let i = start; i < start + w; i += step) {
      const m = main[i + lag];
      dot += tail[i] * m;
      me += m * m;
    }
    return me > 0 ? dot / Math.sqrt(me * (te / step)) : 0;
  };
  // Coarse pass on every 4th sample and lag, then refine around the best.
  const pick = (from: number, to: number, step: number, sampleStep: number) => {
    let best = from;
    let bestScore = -Infinity;
    for (let lag = from; lag <= to; lag += step) {
      // Ties (repeating sounds) go to the lag nearest the expected one.
      const score = ncc(lag, sampleStep) - Math.abs(lag - c) * 1e-7;
      if (score > bestScore) {
        bestScore = score;
        best = lag;
      }
    }
    return best;
  };
  const coarse = pick(-maxL, maxL, 4, 4);
  const fine = pick(Math.max(-maxL, coarse - 8), Math.min(maxL, coarse + 8), 1, 1);
  const score = ncc(fine, 1);
  if (score < 0.9) return null;
  return { lag: fine / sampleRate, score };
}
