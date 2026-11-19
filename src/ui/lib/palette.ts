/**
 * Picks two pleasant background colors from artwork pixels (pure, tested).
 * Colors are returned as "r, g, b" strings for use in CSS `rgb(var(--x))`.
 */
export type RGB = [number, number, number];

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]: [number, number, number]): RGB {
  if (s === 0) return [l * 255, l * 255, l * 255].map(Math.round) as RGB;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((x) => Math.round(x * 255)) as RGB;
}

/** Keep a color usable as a dark-theme glow: not too dark, not washed out. */
export function tame(c: RGB): RGB {
  const [h, s, l] = rgbToHsl(c);
  return hslToRgb([h, Math.min(0.75, s * 1.1), Math.min(0.5, Math.max(0.28, l))]);
}

/** Two dominant, distinct colors from RGBA pixel data. */
export function pickColors(data: ArrayLike<number>): [RGB, RGB] | null {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(key, e);
  }
  const colors = [...buckets.values()].map((e) => {
    const c: RGB = [e.r / e.n, e.g / e.n, e.b / e.n];
    const [, s, l] = rgbToHsl(c);
    // Prefer colorful, mid-lightness colors; near-black/white count for little.
    const score = e.n * (0.25 + s) * (l < 0.08 || l > 0.92 ? 0.15 : 1);
    return { c, score };
  });
  if (!colors.length) return null;
  colors.sort((a, b) => b.score - a.score);
  const first = colors[0].c;
  const dist = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const second = colors.find((x) => dist(x.c, first) > 70)?.c ?? first;
  return [tame(first), tame(second)];
}

export const rgbString = (c: RGB) => c.map((x) => Math.round(x)).join(", ");

export function hexToRgb(hex: string | undefined): RGB | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
