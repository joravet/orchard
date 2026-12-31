import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryUse } from "../src/main/memory.ts";

const p = (type: string, mb: number) => ({ type, memory: { privateBytes: mb * 1024, workingSetSize: 999_999 } });

test("memory is split into app, page and graphics, and adds up", () => {
  const use = memoryUse([p("Browser", 80), p("GPU", 150), p("Tab", 200), p("Tab", 10), p("Utility", 16), p("Utility", 72)]);
  assert.deepEqual(use, { total: 528, app: 168, page: 210, graphics: 150 });
});

test("without private bytes it falls back to the working set", () => {
  assert.equal(memoryUse([{ type: "Tab", memory: { workingSetSize: 2048 } }]).page, 2);
  assert.equal(memoryUse([]).total, 0);
});
