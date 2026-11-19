/**
 * Pure audio helpers (unit-tested): loudness measurement (EBU R128 style
 * gating), normalization gain, volume curve and EQ presets.
 */

/** Loudness (LUFS) of one 400 ms block from the summed per-channel mean squares. */
export function blockLoudness(sumMeanSquare: number): number {
  return sumMeanSquare > 0 ? -0.691 + 10 * Math.log10(sumMeanSquare) : -Infinity;
}

/**
 * Integrated loudness from 400 ms blocks (each the sum of channel mean
 * squares, K-weighted), with the -70 LUFS absolute gate and -10 LU relative
 * gate from ITU-R BS.1770. Returns null until there's enough audio.
 */
export function integratedLoudness(blocks: number[], minBlocks = 10): number | null {
  const abs = blocks.filter((ms) => blockLoudness(ms) > -70);
  if (abs.length < minBlocks) return null;
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const relGate = blockLoudness(mean(abs)) - 10;
  const rel = abs.filter((ms) => blockLoudness(ms) > relGate);
  if (!rel.length) return null;
  return blockLoudness(mean(rel));
}

/** Gain (dB) to bring a track to the target loudness, limited both ways. */
export function normalizationGain(target: number, measured: number | null, maxBoost = 12, maxCut = 18): number {
  if (measured === null || !Number.isFinite(measured)) return 0;
  return Math.max(-maxCut, Math.min(maxBoost, target - measured));
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);

/**
 * Slider position (0..1) -> amplitude. The exponential curve spends more of
 * the slider on quiet levels, so small adjustments at low volume are easier.
 */
export function volumeCurve(v: number, exponential: boolean): number {
  const x = Math.min(1, Math.max(0, v));
  return exponential ? x * x : x;
}

export const LOUDNESS_TARGETS = [
  { lufs: -18, label: "Dynamic", note: "Most headroom, quieter" },
  { lufs: -16, label: "Apple", note: "Apple Music's Sound Check" },
  { lufs: -14, label: "Balanced", note: "Like Spotify & YouTube" },
  { lufs: -11, label: "Loud", note: "Louder, a bit less dynamic" },
  { lufs: -8, label: "Maximum", note: "Loudest; peaks are limited" },
] as const;

export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Bass Boost": [6, 5, 4, 2, 0.5, 0, 0, 0, 0, 0],
  "Bass Reducer": [-6, -5, -4, -2, -0.5, 0, 0, 0, 0, 0],
  "Treble Boost": [0, 0, 0, 0, 0, 0.5, 2, 3.5, 4.5, 5],
  "Vocal Boost": [-2, -2, -1, 0, 2, 3.5, 3.5, 2, 0.5, -0.5],
  Loudness: [5, 4, 2, 0, -1, -1, 0, 1.5, 3.5, 4.5],
  Acoustic: [3.5, 3, 2, 0.5, 1, 1, 2, 2.5, 2, 1.5],
  Electronic: [4, 3.5, 1, 0, -1.5, 1.5, 0.5, 1, 3.5, 4],
  "Hip-Hop": [4.5, 4, 1.5, 2.5, -1, -1, 1, -0.5, 1.5, 2.5],
  Rock: [4, 3, 2, 0.5, -0.5, -0.5, 1, 2.5, 3, 3.5],
  Classical: [3.5, 3, 2.5, 1.5, -1, -1, 0, 2, 2.5, 3],
  "Late Night": [3, 2, 1, 0, -1, 0, 1, 1.5, 1, 0],
};

/** Pre-amp that keeps the boosted bands from clipping. */
export function eqPreamp(gains: number[]): number {
  const db = Math.round(Math.max(0, ...gains) * 0.8 * 100) / 100;
  return db === 0 ? 0 : -db;
}

export type FadeCurve = "smooth" | "equal-power" | "linear";

/**
 * Gain values for a fade from `from` to `to` (0..1). "smooth" is an S-curve,
 * "equal-power" keeps perceived loudness steady (sin/cos), "linear" is plain.
 */
export function fadeCurve(kind: FadeCurve, from: number, to: number, n = 64): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? 1 : i / (n - 1);
    let p: number;
    if (kind === "linear") p = x;
    else if (kind === "equal-power") p = from > to ? 1 - Math.cos((x * Math.PI) / 2) : Math.sin((x * Math.PI) / 2);
    else p = x * x * (3 - 2 * x); // smoothstep
    out[i] = Math.max(0.0001, from + (to - from) * p);
  }
  return out;
}

export const FADE_CONTEXTS = [
  { id: "album", label: "Albums" },
  { id: "playlist", label: "Playlists" },
  { id: "library", label: "Library songs" },
  { id: "artist", label: "Artist pages" },
  { id: "station", label: "Radio" },
  { id: "other", label: "Everything else" },
] as const;
export type PlayContextKind = (typeof FADE_CONTEXTS)[number]["id"] | "local";

// --- Headphone correction (AutoEQ / EqualizerAPO "ParametricEQ.txt") ---------------

export type PeqFilter = { type: "PK" | "LSC" | "HSC"; fc: number; gain: number; q: number };
export type PeqProfile = { name: string; source?: string; preamp: number; filters: PeqFilter[] };

/** Parses EqualizerAPO / AutoEQ parametric EQ text. Returns null if nothing usable. */
export function parseParametricEq(text: string, name = "Custom"): PeqProfile | null {
  let preamp = 0;
  const filters: PeqFilter[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const pre = /^preamp:\s*(-?[\d.]+)\s*db/i.exec(line);
    if (pre) {
      preamp = Number(pre[1]);
      continue;
    }
    const m = /^filter\s*\d*:\s*on\s+(PK|PEQ|LS|LSC|LSQ|HS|HSC|HSQ)\s+fc\s+([\d.]+)\s*hz\s+gain\s+(-?[\d.]+)\s*db(?:\s+q\s+([\d.]+))?/i.exec(line);
    if (!m) continue;
    const t = m[1].toUpperCase();
    const type: PeqFilter["type"] = t.startsWith("L") ? "LSC" : t.startsWith("H") ? "HSC" : "PK";
    filters.push({ type, fc: Number(m[2]), gain: Number(m[3]), q: m[4] ? Number(m[4]) : 0.71 });
  }
  if (!filters.length) return null;
  return { name, preamp, filters: filters.slice(0, 10) };
}

export type AutoEqEntry = { name: string; path: string; source: string };

/** Parses AutoEQ's results/INDEX.md: "- [Name](./source/type/Name) by source". */
export function parseAutoEqIndex(md: string): AutoEqEntry[] {
  const out: AutoEqEntry[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\s*-\s*\[(.+?)\]\(\.?\/?(.+?)\)\s*(?:by\s+(.+?))?\s*$/.exec(line);
    if (!m) continue;
    let path: string;
    try {
      path = decodeURIComponent(m[2]);
    } catch {
      path = m[2];
    }
    out.push({ name: m[1], path, source: m[3]?.trim() ?? path.split("/")[0] });
  }
  return out;
}

export const AUTOEQ_RAW = "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results";

/** URL of an AutoEQ entry's ParametricEQ.txt. */
export function autoEqProfileUrl(e: AutoEqEntry): string {
  const enc = (s: string) => s.split("/").map(encodeURIComponent).join("/");
  return `${AUTOEQ_RAW}/${enc(e.path)}/${encodeURIComponent(`${e.name} ParametricEQ.txt`)}`;
}

/**
 * Built-in profiles for headphones AutoEQ has no measurement for. These are
 * gentle estimates from published reviews, not measurements: small gains,
 * broad filters, and clearly labelled as such in the UI.
 */
export const ESTIMATED_PROFILES: (PeqProfile & { aliases: string[]; basis: string })[] = [
  {
    name: "Fractal Design Scape (estimated)",
    source: "estimate from reviews, not a measurement",
    basis:
      "Reviews (TechPowerUp, Igor'sLAB) describe slightly less bass than the Harman target, a dip around 200–400 Hz, a forward 2–4 kHz presence region, a narrow notch near 5 kHz and a roll-off above 10 kHz. This nudges each of those back, gently.",
    aliases: ["fractal", "scape", "fractal design"],
    preamp: -3.2,
    filters: [
      { type: "LSC", fc: 105, gain: 2.5, q: 0.71 },
      { type: "PK", fc: 300, gain: 1.5, q: 1.0 },
      { type: "PK", fc: 3000, gain: -1.5, q: 1.4 },
      { type: "PK", fc: 5200, gain: 2.0, q: 4.0 },
      { type: "HSC", fc: 10000, gain: 2.0, q: 0.71 },
    ],
  },
];
