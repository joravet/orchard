import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchAllFast, type FetchPage } from "../src/ui/lib/paging.ts";
import { sortTracks, sortAvailable } from "../src/ui/lib/sort.ts";
import type { ApiPage, Resource } from "../src/ui/musickit/types.ts";

const make = (n: number): Resource[] =>
  Array.from({ length: n }, (_, i) => ({ id: `i.${i}`, type: "library-songs", attributes: { name: `S${i}` } }));

/** Fake Apple API: offset paging, optional total, latency, optional flakiness. */
function fakeApi(items: Resource[], opts: { withTotal?: boolean; delay?: number; failEvery?: number } = {}) {
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchPage: FetchPage = async (path, params) => {
    calls++;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((r) => setTimeout(r, opts.delay ?? 5));
      if (opts.failEvery && calls % opts.failEvery === 0) throw new Error("429 Too Many Requests");
      const limit = Number(params.limit ?? 25);
      const offset = Number(params.offset ?? 0);
      const data = items.slice(offset, offset + limit);
      const page: ApiPage = { data };
      if (offset + limit < items.length) page.next = `${path}?offset=${offset + limit}`;
      if (opts.withTotal) page.meta = { total: items.length };
      return page;
    } finally {
      inFlight--;
    }
  };
  return { fetchPage, stats: () => ({ calls, maxInFlight }) };
}

for (const withTotal of [true, false]) {
  test(`fetchAllFast returns every item in order (total ${withTotal ? "known" : "unknown"})`, async () => {
    const items = make(11_037);
    const api = fakeApi(items, { withTotal });
    let progressCalls = 0;
    const out = await fetchAllFast(api.fetchPage, "/v1/me/library/playlists/p.x/tracks", {}, {
      onProgress: () => progressCalls++,
    });
    assert.equal(out.length, items.length);
    assert.deepEqual(out.map((t) => t.id), items.map((t) => t.id));
    assert.ok(api.stats().maxInFlight > 1, "should fetch pages in parallel");
    assert.ok(progressCalls >= 2);
  });
}

test("fetchAllFast is much faster than sequential paging", async () => {
  const items = make(5_000); // 50 pages at 20ms each = ~1s sequential
  const api = fakeApi(items, { delay: 20 });
  const t0 = Date.now();
  await fetchAllFast(api.fetchPage, "/x", {}, { concurrency: 8 });
  const ms = Date.now() - t0;
  assert.ok(ms < 500, `took ${ms}ms`);
});

test("fetchAllFast retries rate-limited pages", async () => {
  const items = make(1_000);
  const api = fakeApi(items, { failEvery: 4 });
  const out = await fetchAllFast(api.fetchPage, "/x");
  assert.deepEqual(out.map((t) => t.id), items.map((t) => t.id));
});

test("fetchAllFast handles single and empty pages", async () => {
  assert.equal((await fetchAllFast(fakeApi(make(40)).fetchPage, "/x")).length, 40);
  assert.equal((await fetchAllFast(fakeApi(make(100)).fetchPage, "/x")).length, 100);
  assert.equal((await fetchAllFast(fakeApi([]).fetchPage, "/x")).length, 0);
});

// --- sorting ---------------------------------------------------------------------------

const song = (id: string, a: Partial<NonNullable<Resource["attributes"]>>): Resource => ({ id, type: "library-songs", attributes: a });

const sample = [
  song("1", { name: "beta", artistName: "Zed", albumName: "A2", dateAdded: "2024-01-05", durationInMillis: 300 }),
  song("2", { name: "Alpha", artistName: "amy", albumName: "A1", dateAdded: "2025-06-01", durationInMillis: 100 }),
  song("3", { name: "track 10", artistName: "Amy", albumName: "A1", trackNumber: 2, durationInMillis: 200 }),
  song("4", { name: "track 9", artistName: "Amy", albumName: "A1", trackNumber: 1, dateAdded: "2023-03-03", durationInMillis: 200 }),
];
const ids = (r: Resource[]) => r.map((t) => t.id).join(",");

test("playlist order and reverse", () => {
  assert.equal(ids(sortTracks(sample, { key: "playlist", dir: "asc" })), "1,2,3,4");
  assert.equal(ids(sortTracks(sample, { key: "playlist", dir: "desc" })), "4,3,2,1");
});

test("title sort is case-insensitive and natural", () => {
  assert.equal(ids(sortTracks(sample, { key: "title", dir: "asc" })), "2,1,4,3");
});

test("artist sort groups album and track number", () => {
  assert.equal(ids(sortTracks(sample, { key: "artist", dir: "asc" })), "2,4,3,1");
});

test("date added: newest first, missing dates last", () => {
  assert.equal(ids(sortTracks(sample, { key: "dateAdded", dir: "desc" })), "2,1,4,3");
  assert.equal(ids(sortTracks(sample, { key: "dateAdded", dir: "asc" })), "4,1,2,3");
});

test("duration sort is stable", () => {
  assert.equal(ids(sortTracks(sample, { key: "duration", dir: "asc" })), "2,3,4,1");
});

test("sortAvailable detects missing fields", () => {
  assert.equal(sortAvailable(sample, "dateAdded"), true);
  assert.equal(sortAvailable([song("x", { name: "x" })], "releaseDate"), false);
});

import { displayMoveToUnderlying, moveIndices } from "../src/ui/lib/sort.ts";

test("moveIndices moves one or several items, keeping their order", () => {
  const l = ["a", "b", "c", "d", "e"];
  assert.deepEqual(moveIndices(l, [4], 0), ["e", "a", "b", "c", "d"]);
  assert.deepEqual(moveIndices(l, [0], 5), ["b", "c", "d", "e", "a"]);
  assert.deepEqual(moveIndices(l, [1], 3), ["a", "c", "b", "d", "e"]);
  assert.deepEqual(moveIndices(l, [3, 0], 2), ["b", "a", "d", "c", "e"]);
  assert.deepEqual(moveIndices(l, [2], 2), l); // dropped in place
  assert.deepEqual(moveIndices(l, [2], 3), l);
});

test("moves in a reversed (recently added first) view map to the right playlist positions", () => {
  const playlist = ["a", "b", "c", "d", "e"];
  const display = [...playlist].reverse(); // e d c b a
  // drag "a" (display 4) to the top of the display
  const wantDisplay = moveIndices(display, [4], 0); // a e d c b
  const m = displayMoveToUnderlying(5, [4], 0, true);
  assert.deepEqual(moveIndices(playlist, m.from, m.to).reverse(), wantDisplay);
  // drag "e","c" (display 0,2) below "b" (before display 4)
  const want2 = moveIndices(display, [0, 2], 4);
  const m2 = displayMoveToUnderlying(5, [0, 2], 4, true);
  assert.deepEqual(moveIndices(playlist, m2.from, m2.to).reverse(), want2);
});

// --- Lists must match Apple's own total --------------------------------------------------

/** Apple's real answers for his Liked: every page says total 11,527 (recorded 2026-12-08). */
function brokenApi(items: Resource[], broken: (offset: number) => ApiPage | "404" | null) {
  const base = fakeApi(items, { withTotal: true });
  const fetchPage: FetchPage = async (path, params) => {
    const b = broken(Number(params.offset ?? 0));
    if (b === "404") throw Object.assign(new Error("Apple Music 404 Resource Not Found"), { status: 404 });
    return b ?? base.fetchPage(path, params);
  };
  return fetchPage;
}

test("fetchAllFast: a list cut short by a bad page is an error, not a short list", async () => {
  const { IncompleteError } = await import("../src/ui/lib/paging.ts");
  const items = make(11_527);
  const cases: [string, (o: number) => ApiPage | "404" | null][] = [
    ["404 page", (o) => (o === 400 ? "404" : null)],
    ["empty page", (o) => (o === 1100 ? { data: [], meta: { total: 11_527 } } : null)],
    ["page without next", (o) => (o === 400 ? { data: items.slice(400, 500), meta: { total: 11_527 } } : null)],
    ["first page without next", (o) => (o === 0 ? { data: items.slice(0, 100), meta: { total: 11_527 } } : null)],
  ];
  for (const [name, broken] of cases) {
    await assert.rejects(fetchAllFast(brokenApi(items, broken), "/v1/me/library/playlists/p.x/tracks"), (e: unknown) => {
      assert.ok(e instanceof IncompleteError, name);
      assert.equal((e as InstanceType<typeof IncompleteError>).total, 11_527);
      return true;
    });
  }
});

test("fetchAllFast: lists that match the total (or nearly) load as before", async () => {
  const items = make(11_527);
  assert.equal((await fetchAllFast(brokenApi(items, () => null), "/x")).length, 11_527);
  // Apple's count can be off by a song or two (e.g. one it can't return): still a whole list.
  const have = items.slice(0, 11_525);
  const nearly: FetchPage = async (path, params) => {
    const offset = Number(params.offset ?? 0);
    const limit = Number(params.limit ?? 100);
    const page: ApiPage = { data: have.slice(offset, offset + limit), meta: { total: 11_527 } };
    if (offset + limit < have.length) page.next = `${path}?offset=${offset + limit}`;
    return page;
  };
  assert.equal((await fetchAllFast(nearly, "/x")).length, 11_525);
});
