import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRange } from "../src/main/range.ts";

test("parts of a file", () => {
  assert.deepEqual(parseRange("bytes=0-", 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=40-", 100), { start: 40, end: 99 });
  assert.deepEqual(parseRange("bytes=40-59", 100), { start: 40, end: 59 });
  assert.deepEqual(parseRange("bytes=40-500", 100), { start: 40, end: 99 });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
});

test("the whole file, or no such part", () => {
  for (const h of [null, "", "bytes=-", "bytes=0-1,5-6", "items=0-1", "bytes=9-3"]) assert.equal(parseRange(h, 100), null);
  assert.equal(parseRange("bytes=100-", 100), "invalid");
  assert.equal(parseRange("bytes=0-", 0), "invalid");
  assert.equal(parseRange("bytes=-0", 100), "invalid");
});
