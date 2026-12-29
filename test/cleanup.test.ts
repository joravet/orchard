import { test } from "node:test";
import assert from "node:assert/strict";
import { applyChanges, canDeleteById, findIssues, issueKeys, openIssues, pickReplacement, type Change } from "../src/ui/lib/cleanup.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const song = (id: string, name: string, artistName: string, sec = 200, catalogId: string | null = `9${id.replace(/\D/g, "")}`, albumName = "A"): Resource => ({
  id,
  type: "library-songs",
  attributes: { name, artistName, albumName, durationInMillis: sec * 1000, ...(catalogId ? { playParams: { id, kind: "song", catalogId } } : {}) },
});
const at = (i: ReturnType<typeof findIssues>) => i.dupes.map((d) => [d.kind, d.spots.map((s) => s.index)]);

test("exact copies, other releases, and different versions", () => {
  const list = [
    song("i.1", "Alpha", "X"),
    song("i.2", "Beta (feat. Y)", "X"),
    song("i.1", "Alpha", "X"),
    song("i.3", "Beta", "X", 202),
    song("i.4", "Alpha", "X", 330), // a live version
    song("i.5", "Alpha", "Somebody Else"),
  ];
  assert.deepEqual(at(findIssues(list)), [["same", [0, 2]], ["similar", [1, 3]]]);
});

test("the same Apple Music song under two library entries or titles", () => {
  assert.deepEqual(at(findIssues([song("i.1", "Alpha", "X", 200, "77"), song("i.2", "Alpha", "X", 200, "77")])), [["same", [0, 1]]]);
  assert.deepEqual(at(findIssues([song("i.1", "Haru", "X", 200, "77"), song("i.2", "\u6625", "X", 200, "77")])), [["same", [0, 1]]]);
});

test("Japanese titles aren't all the same song", () => {
  assert.equal(findIssues([song("i.1", "\u6625", "X"), song("i.2", "\u590f", "X")]).dupes.length, 0);
});

test("unavailable songs, and whether a copy that plays is there already", () => {
  const i = findIssues([song("i.1", "Gone", "X", 200, null), song("i.2", "Lost", "X", 200, null), song("i.3", "Gone", "X", 201)]);
  assert.deepEqual(i.unavailable.map((u) => [u.spot.index, u.elsewhere?.index]), [[0, 2], [1, undefined]]);
  assert.equal(i.dupes.length, 0);
});

test("ignored issues stay hidden until something about them changes", () => {
  const two = [song("i.1", "Alpha", "X"), song("i.1", "Alpha", "X")];
  const all = findIssues(two);
  const ignored = new Set(issueKeys(all));
  assert.equal(issueKeys(openIssues(all, ignored)).length, 0);
  assert.equal(issueKeys(openIssues(findIssues([...two, two[0]]), ignored)).length, 1);
});

test("pickReplacement: only the same song, same album first", () => {
  const gone = song("i.1", "Alpha", "X", 200, null, "First");
  const picks = [song("1", "Alpha", "X", 200, "1", "Hits"), song("2", "Alpha", "X", 201, "2", "First"), song("3", "Alpha", "Cover Band", 200, "3"), song("4", "Alpha", "X", 260, "4", "First")];
  assert.equal(pickReplacement(gone, picks)?.id, "2");
  assert.equal(pickReplacement(gone, picks.slice(2)), null);
  assert.equal(pickReplacement(gone, [song("5", "Alpha", "X", 200, null)]), null);
});

test("applyChanges keeps every other song in place; deleting by id only when it can't take a second copy", () => {
  const list = [song("i.1", "A", "X"), song("i.2", "B", "X"), song("i.1", "A", "X"), song("i.3", "C", "X")];
  const rm = (i: number) => new Map<number, Change>([[i, { remove: true }]]);
  assert.deepEqual(applyChanges(list, rm(2)).map((t) => t.id), ["i.1", "i.2", "i.3"]);
  assert.equal(canDeleteById(list, rm(2)), false);
  assert.equal(canDeleteById(list, rm(1)), true);
  const swap = new Map<number, Change>([[1, { replace: song("5", "B", "X") }]]);
  assert.deepEqual(applyChanges(list, swap).map((t) => t.id), ["i.1", "5", "i.1", "i.3"]);
  assert.equal(canDeleteById(list, swap), false);
});

test("a big playlist is quick", () => {
  const list = Array.from({ length: 12_000 }, (_, i) => song(`i.${i}`, `Song ${i % 11_900}`, `Artist ${i % 300}`));
  const t = performance.now();
  findIssues(list);
  assert.ok(performance.now() - t < 1000);
});
