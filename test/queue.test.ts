import { test } from "node:test";
import assert from "node:assert/strict";
import {
  artworkUrl,
  formatTime,
  formatTotal,
  moveItem,
  preparePlayable,
  shuffleKeepFirst,
  splitNext,
} from "../src/ui/lib/queue.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const track = (id: string, playable = true): Resource => ({
  id,
  type: "library-songs",
  attributes: { name: id, playParams: playable ? { id, kind: "song", isLibrary: true } : undefined },
});

test("preparePlayable drops unplayable tracks and keeps the chosen start", () => {
  const tracks = [track("a"), track("b", false), track("c"), track("d")];
  const { list, start } = preparePlayable(tracks, 2);
  assert.deepEqual(list.map((t) => t.id), ["a", "c", "d"]);
  assert.equal(list[start].id, "c");
});

test("preparePlayable starts at the next playable track when the chosen one is unavailable", () => {
  const tracks = [track("a"), track("b", false), track("c")];
  const { list, start } = preparePlayable(tracks, 1);
  assert.equal(list[start].id, "c");
});

test("shuffleKeepFirst keeps every item and pins the first", () => {
  const items = Array.from({ length: 200 }, (_, i) => i);
  const out = shuffleKeepFirst(items, 57);
  assert.equal(out[0], 57);
  assert.equal(out.length, 200);
  assert.deepEqual([...out].sort((a, b) => a - b), items);
  assert.notDeepEqual(out.slice(1), items.filter((x) => x !== 57));
});

test("splitNext parses relative paging links", () => {
  const { path, params } = splitNext("/v1/me/library/playlists/p.abc/tracks?offset=100&limit=100");
  assert.equal(path, "/v1/me/library/playlists/p.abc/tracks");
  assert.deepEqual(params, { offset: "100", limit: "100" });
});

test("artworkUrl fills templates", () => {
  assert.equal(artworkUrl("https://x/{w}x{h}bb.{f}", 300), "https://x/300x300bb.webp");
  assert.equal(artworkUrl(undefined, 10), undefined);
});

test("time formatting", () => {
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(3725), "1:02:05");
  assert.equal(formatTotal(90 * 60000), "1 hr 30 min");
  assert.equal(formatTotal(12 * 60000), "12 min");
});

test("moveItem: `to` is the gap before the move", () => {
  const list = ["a", "b", "c", "d"];
  assert.deepEqual(moveItem(list, 0, 3), ["b", "c", "a", "d"]);
  assert.deepEqual(moveItem(list, 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(moveItem(list, 1, 4), ["a", "c", "d", "b"]);
  assert.deepEqual(moveItem(list, 1, 1), list);
  assert.deepEqual(moveItem(list, 1, 2), list);
  assert.deepEqual(list, ["a", "b", "c", "d"]); // the original is left alone
});
