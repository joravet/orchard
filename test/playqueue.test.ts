import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseWindow, findInQueue, matchesItem, planUpNext, sameWindow } from "../src/ui/lib/playqueue.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

/** Library song i.N with catalog id N. */
const song = (n: number): Resource => ({
  id: `i.${n}`,
  type: "library-songs",
  attributes: { name: `S${n}`, playParams: { id: `i.${n}`, kind: "song", isLibrary: true, catalogId: String(n) } },
});
const list = (n: number) => Array.from({ length: n }, (_, i) => song(i));

test("matchesItem: library id, playParams id or catalog id", () => {
  const s = song(7);
  assert.ok(matchesItem(s, { id: "i.7" }));
  assert.ok(matchesItem(s, { id: "7" }));
  assert.ok(!matchesItem(s, { id: "8" }));
});

test("findInQueue: uses the hint when it still lines up", () => {
  const l = list(5);
  const items = l.map((t) => ({ id: t.id }));
  assert.equal(findInQueue(l[3], items, 3), 3);
});

test("findInQueue: Apple dropped songs before it, so the index shifted", () => {
  const l = list(10);
  // Apple dropped every 3rd song; the queue holds catalog ids.
  const items = l.filter((_, i) => i % 3 !== 0).map((_, k, arr) => ({ id: arr[k].attributes!.playParams!.catalogId! }));
  const at = findInQueue(l[8], items, 8);
  assert.equal(items[at].id, "8");
  assert.notEqual(at, 8);
});

test("findInQueue: the song itself was dropped -> -1", () => {
  const l = list(4);
  const items = [l[0], l[1], l[3]].map((t) => ({ id: t.id }));
  assert.equal(findInQueue(l[2], items, 2), -1);
  assert.equal(findInQueue(undefined, items, 0), -1);
});

test("planUpNext off: the rest of the list in order, from the current song", () => {
  const ctx = list(6);
  const plan = planUpNext(ctx, { id: "i.2" }, [{ id: "i.5" }, { id: "i.0" }], false);
  assert.equal(plan.index, 2);
  assert.deepEqual(plan.next.map((t) => t.id), ["i.3", "i.4", "i.5"]);
  assert.deepEqual(plan.extras, []);
});

test("planUpNext on: every other song once, never the current one", () => {
  const ctx = list(50);
  const plan = planUpNext(ctx, { id: "i.10" }, [], true);
  assert.equal(plan.next.length, 49);
  assert.ok(!plan.next.some((t) => t.id === "i.10"));
  assert.equal(new Set(plan.next.map((t) => t.id)).size, 49);
});

test("planUpNext: Play Next / Later songs are kept as extras, in order", () => {
  const ctx = list(4);
  const upcoming = [{ id: "999" }, { id: "i.3" }, { id: "888" }];
  const plan = planUpNext(ctx, { id: "i.1" }, upcoming, false);
  assert.deepEqual(plan.extras, [0, 2]);
});

test("planUpNext: current song not in the list (e.g. queued extra) -> whole list", () => {
  const ctx = list(3);
  const plan = planUpNext(ctx, { id: "777" }, [], false);
  assert.equal(plan.index, -1);
  assert.equal(plan.next.length, 3);
});

test("chooseWindow: starts 100 before the current song, max 12,000", () => {
  assert.deepEqual(chooseWindow(null, 50, 20000), { from: 0, to: 12000 });
  assert.deepEqual(chooseWindow(null, 5000, 20000), { from: 4900, to: 16900 });
});

test("chooseWindow: keeps the window while the song moves inside it", () => {
  const prev = { from: 4900, to: 16900, ids: [] };
  assert.deepEqual(chooseWindow(prev, 5001, 20000), { from: 4900, to: 16900 });
  assert.deepEqual(chooseWindow(prev, 17000, 20000), { from: 16900, to: 20000 });
});

test("sameWindow: song change in an unchanged queue needs no queue write", () => {
  const ids = ["a", "b", "c"];
  const prev = { from: 0, to: 3, ids };
  assert.ok(sameWindow(prev, 0, ["a", "b", "c"]));
  assert.ok(!sameWindow(prev, 0, ["a", "c"]));
  assert.ok(!sameWindow(prev, 1, ["a", "b", "c"]));
  assert.ok(!sameWindow(null, 0, ids));
});
