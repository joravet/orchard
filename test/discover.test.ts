import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreCandidates } from "../src/ui/lib/discover.ts";

test("discover: artists several of yours point to rank first; known ones are excluded", () => {
  const hits = [
    { seed: "Ado", weight: 3, name: "Reol", strength: 0.9 },
    { seed: "LiSA", weight: 2, name: "Reol", strength: 0.6 },
    { seed: "Ado", weight: 3, name: "Kenshi Yonezu", strength: 0.95 },
    { seed: "Ado", weight: 3, name: "Eve", strength: 0.5 },
    { seed: "Ado", weight: 3, name: "Eve", strength: 0.8 }, // same seed twice: strongest counts once
    { seed: "LiSA", weight: 2, name: "Aimer", strength: 0.9 },
  ];
  const out = scoreCandidates(hits, new Set(["kenshiyonezu"]));
  assert.deepEqual(out.map((c) => c.name), ["Reol", "Eve", "Aimer"]);
  assert.deepEqual(out[0].because, ["Ado", "LiSA"]);
  assert.ok(Math.abs(out[1].score - 2.4) < 1e-9);
});
