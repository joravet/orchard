import { test } from "node:test";
import assert from "node:assert/strict";
import { SmoothClock } from "../src/ui/lib/clock.ts";

/** Simulates MusicKit reporting floor(seconds) while sampling at 60fps. */
test("SmoothClock interpolates whole-second reports smoothly", () => {
  const c = new SmoothClock();
  let maxErr = 0;
  let prev = -1;
  for (let ms = 0; ms <= 10_000; ms += 16) {
    const truth = 3 + ms / 1000;
    const out = c.sample(Math.floor(truth), true, ms);
    if (ms > 1200) maxErr = Math.max(maxErr, Math.abs(out - truth));
    if (ms > 1200) assert.ok(out >= prev, `went backwards at ${ms}`);
    prev = out;
  }
  assert.ok(maxErr < 0.05, `error ${maxErr}`);
});

test("SmoothClock follows seeks and pauses", () => {
  const c = new SmoothClock();
  c.sample(10, true, 0);
  c.sample(11, true, 1000);
  assert.ok(Math.abs(c.sample(11, true, 1500) - 11.5) < 0.01);
  // seek to 60
  assert.equal(c.sample(60, true, 1600), 60);
  // pause: time freezes
  const frozen = c.sample(60, false, 1900);
  assert.equal(c.sample(60, false, 4000), frozen);
});

test("SmoothClock prefers the precise media time", () => {
  const c = new SmoothClock();
  assert.equal(c.sample(42, true, 0, 42.731), 42.731);
  // ...but ignores a media element that disagrees wildly
  const t = c.sample(42, true, 100, 300);
  assert.ok(t >= 42 && t < 43.1);
});
