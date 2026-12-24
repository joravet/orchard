import { test } from "node:test";
import assert from "node:assert/strict";
import { airCurve, bassCurve, blendLoudness, flatRamp, introStart, levelAt, loadAttempts, nextRamp, normDb, pickDuration, pickTime, safeText } from "../src/ui/engine/levels.ts";

const near = (a: number, b: number, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test("a fade starts at the current level and ends exactly on target", () => {
  const up = nextRamp(flatRamp(0), "linear", 1, 4, 10);
  assert.equal(levelAt(up, 10), 0);
  near(levelAt(up, 12), 0.5);
  assert.equal(levelAt(up, 14), 1);
  const down = nextRamp(flatRamp(1), "equal-power", 0, 4, 0);
  near(levelAt(down, 2), Math.SQRT1_2);
  assert.equal(levelAt(down, 99), 0);
});

test("a fade that replaces a running one starts where that one was", () => {
  const up = nextRamp(flatRamp(0), "smooth", 1, 4, 0);
  const mid = levelAt(up, 1);
  const down = nextRamp(up, "smooth", 0, 2, 1);
  near(levelAt(down, 1), mid, 1e-6);
  assert.ok(levelAt(down, 2) < mid);
});

test("zero seconds (or nowhere to go) is at once", () => {
  assert.equal(levelAt(nextRamp(flatRamp(0.3), "smooth", 1, 0, 5), 5), 1);
  assert.equal(nextRamp(flatRamp(1), "smooth", 1, 3, 5).dur, 0);
});

test("unknown songs take the carried gain", () => {
  assert.equal(normDb(true, -14, null, -3), -3);
  assert.equal(normDb(true, -14, -10, -3), -4);
  assert.equal(normDb(false, -14, -10, -3), 0);
});

test("early measurements lean on the remembered loudness", () => {
  assert.equal(blendLoudness(undefined, -9, 30), -9);
  assert.equal(blendLoudness(-14, -8, 150), -11);
  assert.equal(blendLoudness(-14, -8, 900), -8);
});

test("a song is tried by catalog id first, library-only songs by library id", () => {
  const both = loadAttempts({ id: "i.abc", type: "library-songs", attributes: { playParams: { id: "i.abc", kind: "song", catalogId: "123" } } });
  assert.deepEqual(both.slice(0, 2), [{ song: "123" }, { song: "i.abc" }]);
  const upload = loadAttempts({ id: "i.up", attributes: { playParams: { id: "i.up", kind: "song", isLibrary: true } } });
  assert.deepEqual(upload[0], { song: "i.up" });
  assert.ok("items" in upload[upload.length - 1]);
});

test("element time is used while it agrees with MusicKit", () => {
  assert.equal(pickTime(61.37, 61), 61.37);
  assert.equal(pickTime(5, 61), 61);
  assert.equal(pickTime(null, 7), 7);
});

test("a preview reports its own length; a filling stream doesn't", () => {
  assert.equal(pickDuration(30.02, 214, true), 30.02);
  assert.equal(pickDuration(29.8, 214, false), 29.8);
  assert.equal(pickDuration(10, 214, true), 214);
  assert.equal(pickDuration(213.6, 214, true), 213.6);
  assert.equal(pickDuration(NaN, 214, true), 214);
});

test("logged errors carry no tokens", () => {
  const text = safeText(new Error("GET https://x.apple.com/a?token=abc failed " + "A".repeat(80)));
  assert.ok(!text.includes("token=abc"));
  assert.ok(!text.includes("A".repeat(60)));
});

test("a crossfade keeps the two songs together equally loud", () => {
  for (const kind of ["smooth", "equal-power"] as const) {
    const up = nextRamp(flatRamp(0), kind, 1, 6, 0, true);
    const down = nextRamp(flatRamp(1), kind, 0, 6, 0, true);
    for (let t = 0; t <= 6; t += 0.25) near(levelAt(up, t) ** 2 + levelAt(down, t) ** 2, 1, 0.02);
  }
});

test("only a silence worth skipping is skipped", () => {
  assert.equal(introStart(0.4), 0);
  assert.equal(introStart(0.95), 0);
  near(introStart(2.5), 2.2);
});

test("the old song is nearly gone well before its fade ends", () => {
  const down = nextRamp(flatRamp(1), "smooth", 0, 6, 0, true);
  const db = (t: number) => 20 * Math.log10(levelAt(down, t));
  near(db(3), -3, 0.1);
  assert.ok(db(5.4) < -25, `${db(5.4)}`);
  assert.ok(db(5.7) < -35, `${db(5.7)}`);
});

test("the bass changes hands once, and is never doubled or missing", () => {
  const out = bassCurve(true), into = bassCurve(false);
  assert.equal(out[0], 0);
  assert.equal(into[0], -26);
  near(out[127], -26);
  near(into[127], 0);
  for (let i = 0; i < 128; i++) near(10 ** (out[i] / 10) + 10 ** (into[i] / 10), 1, 0.01);
});

test("the old song keeps its highs for the first half", () => {
  const air = airCurve();
  assert.equal(air[60], 20_000);
  near(air[127], 2500, 1);
});
