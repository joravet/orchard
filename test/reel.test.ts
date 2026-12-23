import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReel, pickForWheel } from "../src/ui/lib/reel.ts";

test("pickForWheel always shows the winner", () => {
  const items = Array.from({ length: 100 }, (_, i) => i);
  for (let k = 0; k < 20; k++) {
    const r = pickForWheel(items, 16)!;
    assert.equal(r.shown.length, 16);
    assert.equal(r.shown[r.index], r.winner);
  }
  assert.equal(pickForWheel([], 16), null);
});

test("buildReel lands the winner in the middle and every artist can win", () => {
  const items = Array.from({ length: 300 }, (_, i) => `a${i}`);
  const wins = new Set<string>();
  for (let k = 0; k < 6000; k++) {
    const r = buildReel(items, 40, "a7")!;
    assert.equal(r.strip[r.winnerAt], r.winner);
    assert.equal(r.strip[1], "a7");
    assert.ok(r.strip.length >= 40);
    wins.add(r.winner);
  }
  assert.ok(wins.size > 280, `only ${wins.size} distinct winners`);
  const one = buildReel(["solo"], 30)!;
  assert.equal(one.winner, "solo");
});
