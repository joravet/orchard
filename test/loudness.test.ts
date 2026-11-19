import { test } from "node:test";
import assert from "node:assert/strict";
import { blockLoudness, eqPreamp, integratedLoudness, normalizationGain, volumeCurve } from "../src/ui/lib/loudness.ts";

const msFor = (lufs: number) => Math.pow(10, (lufs + 0.691) / 10);

test("integrated loudness of a steady signal is that signal's loudness", () => {
  const blocks = Array.from({ length: 50 }, () => msFor(-14));
  assert.ok(Math.abs(integratedLoudness(blocks)! - -14) < 1e-9);
  assert.ok(Math.abs(blockLoudness(msFor(-20)) - -20) < 1e-9);
});

test("gating ignores silence and very quiet passages", () => {
  const blocks = [...Array.from({ length: 40 }, () => msFor(-12)), ...Array.from({ length: 40 }, () => 0), ...Array.from({ length: 20 }, () => msFor(-40))];
  assert.ok(Math.abs(integratedLoudness(blocks)! - -12) < 1e-9);
  assert.equal(integratedLoudness([msFor(-12)]), null); // not enough audio yet
});

test("normalization gain is limited", () => {
  assert.equal(normalizationGain(-14, -9), -5);
  assert.equal(normalizationGain(-8, -30), 12);
  assert.equal(normalizationGain(-14, null), 0);
});

test("volume curve and EQ preamp", () => {
  assert.equal(volumeCurve(0.5, false), 0.5);
  assert.equal(volumeCurve(0.5, true), 0.25);
  assert.equal(volumeCurve(2, true), 1);
  assert.equal(eqPreamp([0, 6, 2]), -4.8);
  assert.equal(eqPreamp([-3, -1]), 0);
});

import { fadeCurve } from "../src/ui/lib/loudness.ts";
test("fade curves start and end where asked and are monotonic", () => {
  for (const k of ["smooth", "equal-power", "linear"] as const) {
    const down = fadeCurve(k, 1, 0, 32);
    assert.ok(Math.abs(down[0] - 1) < 1e-6 && down[31] <= 0.0001 + 1e-9, k);
    for (let i = 1; i < 32; i++) assert.ok(down[i] <= down[i - 1] + 1e-9, `${k} monotonic`);
    const up = fadeCurve(k, 0, 1, 32);
    assert.ok(up[31] > 0.999, k);
  }
});

import { autoEqProfileUrl, parseAutoEqIndex, parseParametricEq } from "../src/ui/lib/loudness.ts";
test("parses AutoEQ ParametricEQ.txt", () => {
  const p = parseParametricEq(`Preamp: -6.2 dB
Filter 1: ON LSC Fc 105 Hz Gain 7.0 dB Q 0.71
Filter 2: ON PK Fc 100 Hz Gain -2.3 dB Q 1.41
Filter 3: ON HSC Fc 8000 Hz Gain 2.1 dB Q 0.71
Filter 4: OFF PK Fc 3000 Hz Gain 9 dB Q 2`, "Test")!;
  assert.equal(p.preamp, -6.2);
  assert.equal(p.filters.length, 3);
  assert.deepEqual(p.filters[0], { type: "LSC", fc: 105, gain: 7, q: 0.71 });
  assert.equal(parseParametricEq("nothing"), null);
});
test("parses AutoEQ index and builds profile URLs", () => {
  const idx = parseAutoEqIndex(`# Index
- [Sony WH-1000XM5](./oratory1990/over-ear/Sony%20WH-1000XM5) by oratory1990
- [Apple AirPods Max](./crinacle/GRAS%2043AG-7%20over-ear/Apple%20AirPods%20Max) by crinacle on GRAS 43AG-7`);
  assert.equal(idx.length, 2);
  assert.equal(idx[0].path, "oratory1990/over-ear/Sony WH-1000XM5");
  assert.equal(
    autoEqProfileUrl(idx[0]),
    "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/oratory1990/over-ear/Sony%20WH-1000XM5/Sony%20WH-1000XM5%20ParametricEQ.txt"
  );
});
