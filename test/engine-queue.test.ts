import { test } from "node:test";
import assert from "node:assert/strict";
import { PlayQueue, toItem } from "../src/ui/engine/queue.ts";
import { RepeatMode, type Resource } from "../src/ui/musickit/types.ts";

const song = (n: number): Resource => ({
  id: `lib${n}`,
  type: "library-songs",
  attributes: { name: `S${n}`, artistName: "A", albumName: "B", durationInMillis: 1000 * n, artwork: { url: "u" }, playParams: { id: `i.${n}`, kind: "song" } },
});
const songs = (...n: number[]) => n.map(song);
const names = (q: PlayQueue) => q.items.map((x) => x.title!.slice(1)).join(" ");

test("queue items carry the song's details and its playParams id", () => {
  const q = new PlayQueue();
  q.set([song(5), { id: "77", type: "songs" }]);
  const it = q.items[0];
  assert.equal(it.id, "i.5");
  assert.equal(it.type, "library-songs");
  assert.equal(it.title, "S5");
  assert.equal(it.artistName, "A");
  assert.equal(it.albumName, "B");
  assert.equal(it.artwork?.url, "u");
  assert.equal(it.playbackDuration, 5000);
  assert.equal(it.attributes?.playParams?.id, "i.5");
  assert.equal(q.items[1].id, "77");
});

test("the start index is kept inside the list", () => {
  const q = new PlayQueue();
  q.set(songs(1, 2, 3), 9);
  assert.equal(q.position, 2);
  q.set(songs(1, 2, 3), -4);
  assert.equal(q.position, 0);
  q.set([]);
  assert.equal(q.position, -1);
  assert.equal(q.current, null);
});

test("play next / play later keep order, and other items keep their identity", () => {
  const q = new PlayQueue();
  q.set(songs(1, 2, 3), 1);
  const before = [...q.items];
  q.insertNext(songs(8, 9));
  q.append(songs(7));
  assert.equal(names(q), "1 2 8 9 3 7");
  assert.deepEqual([q.items[0], q.items[1], q.items[4]].map((x, i) => x === before[i]), [true, true, true]);
  assert.equal(q.position, 1);
});

test("the same song twice is two entries", () => {
  const q = new PlayQueue();
  const s = song(1);
  q.set([s, s]);
  assert.notEqual(q.items[0], q.items[1]);
  assert.equal(q.items[0].id, q.items[1].id);
});

test("removing: only songs after the current one", () => {
  const q = new PlayQueue();
  q.set(songs(1, 2, 3, 4, 5), 1);
  const v = q.version;
  q.removeAt([0, 1, 99, -1, 1.5]);
  assert.equal(q.version, v);
  q.removeAt([0, 2, 2, 4]);
  assert.equal(names(q), "1 2 4");
  assert.equal(q.version, v + 1);
});

test("moving: the gap is counted before the move, never above the current song", () => {
  const q = new PlayQueue();
  q.set(songs(1, 2, 3, 4, 5), 1);
  q.move(2, 5);
  assert.equal(names(q), "1 2 4 5 3");
  q.move(4, 2);
  assert.equal(names(q), "1 2 3 4 5");
  const v = q.version;
  for (const [a, b] of [[3, 1], [1, 4], [0, 4], [2, 2], [2, 3], [9, 2]]) q.move(a, b);
  assert.equal(q.version, v);
});

test("what comes next, per repeat mode", () => {
  const q = new PlayQueue();
  assert.equal(q.nextIndex(RepeatMode.all), -1);
  q.set(songs(1, 2), 0);
  assert.equal(q.nextIndex(RepeatMode.none), 1);
  assert.equal(q.nextIndex(RepeatMode.one), 0);
  assert.equal(q.skipIndex(RepeatMode.one), 1);
  q.position = 1;
  assert.equal(q.nextIndex(RepeatMode.none), -1);
  assert.equal(q.nextIndex(RepeatMode.all), 0);
  assert.equal(q.skipIndex(RepeatMode.one), -1);
});

test("12,000 songs: edits stay fast", () => {
  const q = new PlayQueue();
  const list = Array.from({ length: 12_000 }, (_, i) => song(i));
  const t = performance.now();
  q.set(list, 5);
  for (let i = 0; i < 20; i++) {
    q.removeAt(Array.from({ length: q.length }, (_, k) => k));
    q.append(list);
    q.move(q.length - 1, 6);
  }
  assert.equal(q.length, 12_006);
  assert.ok(performance.now() - t < 2000, `${performance.now() - t} ms`);
});

test("a local file keeps its path in the queue; Apple songs have none", () => {
  const file: Resource = { id: "local:x", type: "local-songs", href: "C:\\Music\\a.flac", attributes: { name: "A", playParams: { id: "local:x", kind: "local" } } };
  assert.equal(toItem(file).href, file.href);
  assert.equal(toItem(file).type, "local-songs");
  assert.equal(toItem({ id: "1", type: "songs", href: "/v1/catalog/us/songs/1", attributes: {} }).href, undefined);
});
