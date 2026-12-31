import { test } from "node:test";
import assert from "node:assert/strict";
import { countOf, isPlay, isSkip, logKey, oftenSkipped, readLog, unplayed, UNPLAYED_AFTER_DAYS, type PlayLog } from "../src/ui/lib/plays.ts";
import { findIssues, issueKeys } from "../src/ui/lib/cleanup.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const song = (lib: string, cat: string | null, dateAdded = "2020-01-01T00:00:00Z"): Resource => ({ id: lib, type: "library-songs", attributes: { name: `S${lib}`, artistName: "X", dateAdded, durationInMillis: 200_000, playParams: { id: lib, kind: "song", isLibrary: true, ...(cat ? { catalogId: cat } : {}) } } });

test("play, skip, or neither", () => {
  assert.equal(isPlay(100, 200), true);
  assert.equal(isPlay(240, 900), true);
  assert.equal(isSkip(30, 30, 200), true);
  assert.equal(isSkip(1, 1, 200), true); // skipped right away
  assert.equal(isSkip(0, 0, 200), true);
  assert.equal(isSkip(120, 120, 200), false); // that was a play
  assert.equal(isSkip(10, 190, 200), false); // resumed near the end
  assert.equal(isSkip(3, 90, 200), false); // resumed just before the middle
  assert.equal(isSkip(10, 10, 0), false); // a station
});

test("one song, however it's played", () => {
  const t = song("i.a", "77");
  assert.equal(logKey("i.a", t), "c:77");
  assert.equal(logKey("77", t), "c:77");
  assert.equal(logKey("i.b", t), "l:i.b"); // the queue still shows the last song
  assert.equal(logKey("ra.123"), null);
  const log: PlayLog = { since: 1, songs: { "c:77": { p: 1, s: 2 }, "l:i.a": { s: 1 } } };
  assert.deepEqual(countOf(log, t), { plays: 1, skips: 3 });
});

test("often skipped needs three skips and three out of four", () => {
  assert.deepEqual([[0, 2], [0, 3], [1, 3], [2, 5], [2, 6]].map(([plays, skips]) => oftenSkipped({ plays, skips })), [false, true, true, false, true]);
});

test("cleanup lists them, most skipped first, only when it has counts", () => {
  const list = [song("i.a", "1"), song("i.b", "2"), song("i.c", "3")];
  const counts: Record<string, number> = { "i.a": 3, "i.c": 9 };
  const issues = findIssues(list, (t) => ({ plays: 0, skips: counts[t.id] ?? 0 }));
  assert.deepEqual(issueKeys(issues), ["s:i.c", "s:i.a"]);
  assert.equal(findIssues(list).skipped.length, 0);
});

test("not played: only after enough counting, and only songs that were there all along", () => {
  const since = Date.parse("2026-01-01T00:00:00Z");
  const later = since + (UNPLAYED_AFTER_DAYS + 1) * 86_400_000;
  const list = [song("i.a", "1"), song("i.b", "2"), song("i.c", "3"), song("i.d", "4", "2026-02-01T00:00:00Z"), song("i.e", "5"), song("i.f", "6", "2010-01-01T00:00:00Z")];
  const log: PlayLog = { since, songs: { "c:1": { p: 1 }, "c:2": { h: 5 }, "c:3": { s: 1 } } };
  assert.deepEqual(unplayed(log, list, new Set(["c:5"]), later).map((x) => x.track.id), ["i.f", "i.c"]);
  assert.deepEqual(unplayed(log, list, new Set(), later - 5 * 86_400_000), []);
});

test("a damaged log isn't used", () => {
  assert.equal(readLog(undefined), null);
  assert.equal(readLog({ songs: {} }), null);
  assert.deepEqual(readLog({ since: 5, songs: {} }), { since: 5, songs: {} });
});
