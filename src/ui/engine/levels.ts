/**
 * Pure rules of the two-player engine's sound side (unit-tested): fade levels,
 * normalization gain, and what to make of MusicKit's ids, times and errors.
 */
import { fadeCurve, normalizationGain, type FadeCurve } from "../lib/loudness.ts";
import type { MKMediaItem, PlayParams } from "../musickit/types.ts";

/** A fade as it was scheduled, so the level can be worked out at any moment (AudioParam.value lags). */
export type Ramp = { curve: Float32Array; start: number; dur: number };

export const flatRamp = (level: number, at = 0): Ramp => ({ curve: Float32Array.of(level), start: at, dur: 0 });

/** The level at time `t`: linear between the curve's points, like setValueCurveAtTime. */
export function levelAt(r: Ramp, t: number): number {
  const last = r.curve.length - 1;
  if (last <= 0 || r.dur <= 0 || t >= r.start + r.dur) return r.curve[last];
  if (t <= r.start) return r.curve[0];
  const x = ((t - r.start) / r.dur) * last;
  const i = Math.floor(x);
  return r.curve[i] + (r.curve[i + 1] - r.curve[i]) * (x - i);
}

/**
 * Half of a crossfade. Two different songs add up by power, not by level: with
 * the plain S-curve both are at half in the middle, which sounds 3 dB quieter.
 * This S-curve keeps the sum steady (equal-power already does; "linear" is
 * left as the straight line it says it is).
 */
export function mixCurve(kind: FadeCurve, from: number, to: number, n = 128): Float32Array {
  if (kind !== "smooth") return fadeCurve(kind, from, to, n);
  return Float32Array.from({ length: n }, (_, i) => {
    const x = i / (n - 1);
    const p = x * x * (3 - 2 * x);
    return Math.sqrt(from * from + (to * to - from * from) * p);
  });
}

/** Where a song's sound starts, from when the meter (~0.3 s behind) first heard it. Under ~0.7 s isn't worth a seek. */
export function introStart(heardAt: number): number {
  const start = heardAt - 0.3;
  return start < 0.7 ? 0 : start;
}

/** A fade from wherever `prev` is right now to `to`. */
export function nextRamp(prev: Ramp, kind: FadeCurve, to: number, seconds: number, now: number, mix = false): Ramp {
  const target = Math.min(1, Math.max(0, to));
  const from = levelAt(prev, now);
  if (!(seconds > 0) || Math.abs(from - target) < 1e-4) return flatRamp(target, now);
  const curve = (mix ? mixCurve : fadeCurve)(kind, from, target, 128);
  // fadeCurve keeps a small floor; a slot must start where it is and reach true silence.
  curve[0] = from;
  curve[curve.length - 1] = target;
  return { curve, start: now, dur: seconds };
}

/** Normalization gain in dB: from the song's loudness, else the gain carried over from the last song. */
export function normDb(normalize: boolean, target: number, loudness: number | null, carryDb: number): number {
  if (!normalize) return 0;
  return loudness === null ? carryDb : normalizationGain(target, loudness);
}

/** Blend a new measurement with the remembered one, so the gain doesn't jump around early on. */
export function blendLoudness(remembered: number | undefined, measured: number, blocks: number): number {
  const weight = Math.min(1, blocks / 300);
  const value = remembered !== undefined ? remembered * (1 - weight) + measured * weight : measured;
  return Math.round(value * 10) / 10;
}

/**
 * The setQueue options to try for a song, best first: the catalog id, the
 * other ids (library-only and uploaded songs have no catalog id), then the
 * resource itself.
 */
export function loadAttempts(item: MKMediaItem): Record<string, unknown>[] {
  const pp = (item.attributes?.playParams ?? (item as { playParams?: PlayParams }).playParams) as PlayParams | undefined;
  const numeric = /^\d+$/.test(item.id) ? item.id : undefined;
  const ids = [...new Set([pp?.catalogId, numeric, pp?.id, item.id].filter((x): x is string => !!x))];
  return [
    ...ids.map((id) => ({ song: id })),
    { items: [{ id: item.id, type: item.type ?? "song", attributes: item.attributes ?? { playParams: pp } }] },
  ];
}

/** The media element's time is precise; MusicKit's (whole seconds) is the check on it. */
export function pickTime(element: number | null, kit: number): number {
  if (element === null || !Number.isFinite(element)) return kit || 0;
  return Math.abs(element - kit) < 2 ? element : kit || 0;
}

/**
 * Song length. When only a ~30 s preview arrives (DRM refused) the stream's own
 * length is the true one, not the song's. A still-filling MSE stream can report
 * a short length too, so there it only counts if it looks like a preview.
 */
export function pickDuration(element: number, kit: number, mse: boolean): number {
  const el = Number.isFinite(element) && element > 0 ? element : 0;
  const mk = Number.isFinite(kit) && kit > 0 ? kit : 0;
  if (!el || !mk) return el || mk;
  if (!mse || Math.abs(el - mk) < 2) return el;
  return el >= 25 && el <= 31.5 && mk > 45 ? el : mk;
}

/** An error as text that's safe to log: no URL queries (they can carry tokens), no token-like strings. */
export function safeText(err: unknown): string {
  const e = err as { errorCode?: string; name?: string; message?: string } | null;
  const text = [e?.errorCode, e?.name, e?.message].filter(Boolean).join(" ") || String(err);
  return text
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/g, "$1")
    .replace(/[A-Za-z0-9+/_=.-]{60,}/g, "…")
    .slice(0, 300);
}
