import { test } from "node:test";
import assert from "node:assert/strict";
import { backupFiles, backupName, toDelete } from "../src/main/backupRules.ts";

const day = (n: number) => backupName(new Date(2026, 0, n)); // n-th day of 2026

test("two weeks of backups stay, plus the first of each month", () => {
  const all = Array.from({ length: 100 }, (_, i) => day(i + 1)); // Jan 1 - Apr 10
  const gone = new Set(toDelete(all));
  const kept = all.filter((n) => !gone.has(n));
  assert.equal(kept.length, 14 + 3);
  for (const n of ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-10"]) assert.ok(kept.includes(`orchard-${n}.json`));
  assert.deepEqual(toDelete(kept), []); // and it's stable
});

test("few backups, or files that aren't ours, are never deleted", () => {
  assert.deepEqual(toDelete([day(1), day(2)]), []);
  const others = Array.from({ length: 40 }, (_, i) => `notes-${i}.json`);
  assert.deepEqual(toDelete(others), []);
  assert.deepEqual(backupFiles(["x.json", day(1), day(3), `${day(4)}.tmp`]), [day(3), day(1)]);
});
