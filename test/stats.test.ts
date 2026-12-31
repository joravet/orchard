import { test } from "node:test";
import assert from "node:assert/strict";
import { compareMonths, daysCovered, formatHours, isSettled, monthBars, monthId, parsePeriod, readSummary, songIdOf, viewsFor, type Summary } from "../src/ui/lib/stats.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const sum = (id: string, minutes: number, more: Partial<Summary> = {}): Summary => ({ id, ...parsePeriod(id), minutes, songCount: 0, artistCount: 0, songs: [], artists: [], albums: [], genres: [], ...more });
const months = (first: number, last: number, minutes = 1000) => Array.from({ length: 12 }, (_, i) => (i + 1 >= first && i + 1 <= last ? sum(monthId(2026, i + 1), minutes) : null));

test("a month asks for its own songs, not the year's list", () => {
  assert.match(viewsFor("month-2026-06"), /top-songs-for-months/);
  assert.doesNotMatch(viewsFor("year-2026"), /for-months/);
  const raw = { id: "month-2026-06", type: "music-summaries", attributes: { listenTimeInMinutes: 12604 }, views: { "top-songs": { data: [{ id: "x", type: "s", attributes: { playCount: 52 } }] }, "top-songs-for-months": { data: [{ id: "bW9udGgtMjAyNi0wNi1tb250aGx5LXNvbmctMTg4OTk5MjEyMw", type: "s", attributes: { playCount: 23, firstPlayed: "2026-06-01T15:02:42Z", lastPlayed: "2026-06-29T17:01:04Z" } }] } } } as unknown as Resource;
  const s = readSummary(raw);
  assert.deepEqual(s.songs, [{ id: "1889992123", plays: 23 }]);
  assert.equal(s.to, "2026-06-29T17:01:04Z");
});

test("songIdOf: the link first, and nothing for ids that aren't readable", () => {
  assert.equal(songIdOf({ id: "!!", type: "s", relationships: { song: { data: [{ id: "5", type: "songs" }] } } }), "5");
  assert.equal(songIdOf({ id: "!!", type: "s" }), null);
});

test("the running month is what's left of the year's total", () => {
  const year = sum("year-2026", 9500, { from: "2026-03-05T12:00:00Z", to: "2026-12-24T12:00:00Z" });
  const bars = monthBars(year, months(3, 11));
  assert.deepEqual(bars[11], { month: 12, minutes: 500, kind: "estimate" });
  assert.equal(bars[0].kind, "none");
});

test("no guess when it could be something else", () => {
  const kinds = (y: Summary, m: (Summary | null)[]) => monthBars(y, m).some((b) => b.kind === "estimate");
  const at = { from: "2026-03-05T12:00:00Z", to: "2026-12-24T12:00:00Z" };
  assert.equal(kinds(sum("year-2026", 9500, { ...at, from: "2026-02-10T12:00:00Z" }), months(3, 11)), false); // played before the first month
  assert.equal(kinds(sum("year-2026", 9500, at), months(3, 10)), false); // two months missing
  assert.equal(kinds(sum("year-2026", 9500, at), months(3, 11).map((m, i) => (i === 5 ? null : m))), false); // a hole
  assert.equal(kinds(sum("year-2026", 8000, at), months(3, 11)), false); // nothing left over
  assert.equal(kinds(sum("year-2026", 9500, { ...at, to: "2026-11-29T12:00:00Z" }), months(3, 11)), false); // not counted yet
  assert.equal(kinds(sum("year-2026", 10500, at), months(3, 12)), false); // all there
});

test("January: a new year shows its running month", () => {
  const jan = sum("year-2027", 900, { from: "2027-01-02T12:00:00Z", to: "2027-01-20T12:00:00Z" });
  assert.deepEqual(monthBars(jan, [])[0], { month: 1, minutes: 900, kind: "estimate" });
  assert.equal(monthBars({ ...jan, to: "2027-02-05T12:00:00Z" }, []).some((b) => b.kind === "estimate"), false);
});

test("the month counting began in is averaged from that day", () => {
  const march = sum("month-2026-03", 2700, { from: "2026-03-05T12:00:00" });
  assert.equal(daysCovered(march), 31);
  assert.equal(daysCovered(march, true), 27);
  assert.equal(compareMonths(sum("month-2026-04", 3000), march, "March", true), "Same as March");
});

test("days, hours and comparisons", () => {
  assert.equal(daysCovered(sum("month-2026-02", 1)), 28);
  assert.equal(daysCovered(sum("year-2026", 1, { from: "2026-03-01T12:00:00", to: "2026-03-10T09:00:00" })), 10);
  assert.deepEqual([45, 60, 380, 114726].map(formatHours), ["45 min", "1 h", "6 h 20 min", "1,912 hours"]);
  assert.equal(compareMonths(sum("month-2026-03", 3100), sum("month-2026-02", 2800), "February"), "Same as February");
  assert.equal(compareMonths(sum("month-2026-04", 3300), sum("month-2026-03", 3100), "March"), "10% more than March");
  assert.equal(compareMonths(sum("month-2026-04", 3300), null, "March"), null);
});

test("finished periods are only final two weeks later", () => {
  assert.equal(isSettled("month-2026-11", new Date(2026, 11, 10).getTime()), false);
  assert.equal(isSettled("month-2026-11", new Date(2026, 11, 20).getTime()), true);
  assert.equal(isSettled("year-2026", new Date(2026, 11, 31).getTime()), false);
  assert.equal(isSettled("year-2026", new Date(2027, 0, 20).getTime()), true);
});
