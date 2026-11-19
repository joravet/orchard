import { test } from "node:test";
import assert from "node:assert/strict";
import { hexToRgb, hslToRgb, pickColors, rgbToHsl } from "../src/ui/lib/palette.ts";

test("hsl round trip", () => {
  for (const c of [[200, 30, 60], [10, 200, 120], [128, 128, 128]] as [number, number, number][]) {
    const back = hslToRgb(rgbToHsl(c));
    back.forEach((v, i) => assert.ok(Math.abs(v - c[i]) <= 1));
  }
});

test("pickColors finds the two main colors and ignores black", () => {
  const px: number[] = [];
  const push = (r: number, g: number, b: number, n: number) => { for (let i = 0; i < n; i++) px.push(r, g, b, 255); };
  push(0, 0, 0, 500); // black border
  push(220, 40, 40, 200); // red
  push(30, 60, 210, 120); // blue
  const [a, b] = pickColors(px)!;
  assert.ok(a[0] > a[2], "first is reddish");
  assert.ok(b[2] > b[0], "second is bluish");
  assert.equal(pickColors([]), null);
  assert.deepEqual(hexToRgb("ff8000"), [255, 128, 0]);
});
