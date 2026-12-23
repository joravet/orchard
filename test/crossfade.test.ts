import { test } from "node:test";
import assert from "node:assert/strict";
import { canStartPrepare, crossfadeStep, nextLead, speedCorrection, tailFadeSeconds } from "../src/ui/lib/crossfade.ts";

test("crossfadeStep: wait, line up, switch, too late", () => {
  assert.equal(crossfadeStep(60, 5), "wait");
  assert.equal(crossfadeStep(19, 5), "prepare");
  assert.equal(crossfadeStep(5, 5), "swap");
  assert.equal(crossfadeStep(0.3, 5), "late");
});

test("canStartPrepare: only with time left to load and align", () => {
  assert.equal(canStartPrepare(30, 5), false);
  assert.equal(canStartPrepare(20, 5), true);
  assert.equal(canStartPrepare(7, 5), false);
});

test("speedCorrection: closes the gap exactly, gently", () => {
  for (const off of [0.004, 0.04, -0.04, 0.15, -0.15]) {
    const { rate, seconds } = speedCorrection(off);
    // Over `seconds` of real time it plays `seconds * rate` of song: off by exactly the gap.
    assert.ok(Math.abs(seconds - seconds * rate - off) < 1e-9, `gap ${off}`);
    assert.ok(Math.abs(1 - rate) <= 0.1 + 1e-9, `rate ${rate}`);
  }
  assert.ok(speedCorrection(0.05).rate < 1);
  assert.ok(speedCorrection(-0.05).rate > 1);
});

test("nextLead: aims earlier by the amount it overshot", () => {
  assert.ok(Math.abs(nextLead(0.35, 0.2) - 0.15) < 1e-9);
  assert.ok(Math.abs(nextLead(0.35, -0.3) - 0.65) < 1e-9);
  assert.equal(nextLead(0, 10), -1);
});

test("tailFadeSeconds: full length unless the old song runs out", () => {
  assert.equal(tailFadeSeconds(6, 20), 6);
  assert.ok(Math.abs(tailFadeSeconds(6, 4) - 3.85) < 1e-9);
  assert.equal(tailFadeSeconds(6, 0.1), 0.3);
});

test("measureLag: finds how far ahead the second player is, to the sample", async () => {
  const { measureLag } = await import("../src/ui/lib/crossfade.ts");
  const sr = 48000;
  let seed = 7;
  // xorshift32: deterministic noise (a song-like signal with no repeats)
  const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296 * 2 - 1;
  };
  const song = Float32Array.from({ length: sr * 2 }, (_, i) => 0.3 * rnd() + 0.2 * Math.sin(i / 20));
  const at = sr; // "now" in the song for the main player
  const n = 32768;
  const window = (offset: number) => song.slice(at - n + offset, at + offset);
  const main = window(0);
  for (const [ms, around] of [[0, 0], [5, 0], [-5, 0], [37.5, 0], [-80, 0], [150, 0.06], [-170, 0.1]]) {
    const shift = Math.round((ms / 1000) * sr);
    const r = measureLag(main, window(shift), sr, undefined, around);
    assert.ok(r, `measured at ${ms} ms`);
    assert.ok(Math.abs(r!.lag * 1000 - ms) < 0.05, `${ms} ms -> ${r!.lag * 1000} ms`);
    assert.ok(r!.score > 0.99);
  }
});

test("measureLag: no answer for silence or unrelated sound", async () => {
  const { measureLag } = await import("../src/ui/lib/crossfade.ts");
  const sr = 48000;
  const n = 16384;
  let seed = 1;
  // xorshift32: deterministic noise (a song-like signal with no repeats)
  const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296 * 2 - 1;
  };
  const a = Float32Array.from({ length: n }, () => rnd());
  const b = Float32Array.from({ length: n }, () => rnd());
  assert.equal(measureLag(a, new Float32Array(n), sr), null);
  assert.equal(measureLag(a, b, sr), null);
});
