import { test } from "node:test";
import assert from "node:assert/strict";
import { creditedOn, findNew, KnownSongs, lookBackDays, needsMore, newSongsOn, releaseKey, scanDue } from "../src/ui/lib/releases.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const H = 3_600_000;
const range = { since: "2026-11-24", today: "2026-12-24" };
let n = 0;
const album = (name: string, artistName: string, releaseDate: string): Resource => ({ id: `al${++n}`, type: "albums", attributes: { name, artistName, releaseDate } });
const song = (name: string, artistName: string, releaseDate = "2026-12-11", playable = true): Resource => ({
  id: `s${++n}`,
  type: "songs",
  attributes: { name, artistName, releaseDate, ...(playable ? { playParams: { id: `s${n}`, kind: "song" } } : {}) },
});
const names = (l: Resource[]) => l.map((r) => r.attributes?.name);

test("scanDue: every few hours, at once the first time, and after the clock was set back", () => {
  assert.equal(scanDue(null, 100 * H, 4), true);
  assert.equal(scanDue(97 * H, 100 * H, 4), false);
  assert.equal(scanDue(96 * H, 100 * H, 4), true);
  assert.equal(scanDue(200 * H, 100 * H, 4), true);
});

test("lookBackDays: always a month, more after a long break", () => {
  const now = 1000 * 24 * H;
  assert.equal(lookBackDays(now - 4 * H, now), 30);
  assert.equal(lookBackDays(now - 40 * 24 * H, now), 47);
  assert.equal(lookBackDays(now - 400 * 24 * H, now), 90);
});

test("creditedOn: main artist, guests in the title, bands with &", () => {
  assert.ok(creditedOn(song("MSG (feat. SZA)", "Don Toliver"), "SZA"));
  assert.ok(creditedOn(song("Glory", "Wale & Smino"), "Smino"));
  assert.ok(creditedOn(song("X", "Mumford & Sons & Pharrell"), "Mumford & Sons"));
  assert.ok(creditedOn(song("X", "Tyler, The Creator"), "Tyler, The Creator"));
  assert.ok(!creditedOn(song("King for a Day", "Future Islands"), "Future"));
});

test("findNew: own releases whole; guest spots and unreleased albums are looked into", () => {
  const views = {
    singles: { data: [album("New single", "SZA", "2026-12-24"), album("Old single", "SZA", "2026-10-01")] },
    "full-albums": { data: [album("Next year", "SZA", "2027-02-01")] },
    "live-albums": { data: [album("Live", "SZA", "2026-12-01")] },
    "compilation-albums": { data: [album("Soundtrack", "Various Artists", "2026-12-02")] },
    "appears-on-albums": { data: [album("Octane", "Don Toliver", "2026-12-03")] },
    "top-songs": { data: [song("Hit", "SZA"), song("Old hit", "SZA", "2020-01-01"), song("Guest hit", "Doja Cat & SZA")] },
  };
  const all = findNew(views, "SZA", range, true);
  assert.deepEqual(names(all.albums), ["New single", "Live"]);
  assert.deepEqual(names(all.inside), ["Next year", "Soundtrack", "Octane"]);
  assert.deepEqual(names(all.songs), ["Hit", "Guest hit"]);
  const own = findNew(views, "SZA", range, false);
  assert.deepEqual(names(own.albums), ["New single", "Live"]);
  assert.deepEqual(names(own.inside), ["Next year"]);
  assert.deepEqual(names(own.songs), ["Hit"]);
});

test("newSongsOn: only new, playable songs with that artist", () => {
  const tracks = [song("A", "SZA"), song("B", "Drake"), song("C", "SZA", "2017-01-01"), song("D", "SZA", "2026-12-20", false), song("E (feat. SZA)", "Drake")];
  assert.deepEqual(names(newSongsOn(tracks, "SZA", range)), ["A", "E (feat. SZA)"]);
});

test("needsMore: only when Apple cut the list off while still recent", () => {
  const data = [album("a", "x", "2026-12-20"), album("b", "x", "2026-12-01")];
  assert.equal(needsMore({ data, next: "/n" }, range.since), true);
  assert.equal(needsMore({ data }, range.since), false);
  assert.equal(needsMore({ data: [...data, album("c", "x", "2025-01-01")], next: "/n" }, range.since), false);
});

test("KnownSongs: the same song on a single and on an album", () => {
  const known = new KnownSongs();
  known.add({ id: "1", name: "MSG", artistName: "Don Toliver & SZA" });
  known.add({ id: "2", name: "\u3042\u3044", artistName: "Aimyon" });
  assert.ok(known.has({ id: "9", name: "MSG (feat. SZA)", artistName: "Don Toliver" }));
  assert.ok(known.has({ id: "9", name: "MSG [From GTAVI]", artistName: "SZA" }));
  assert.ok(!known.has({ id: "9", name: "MSG", artistName: "Someone Else" }));
  assert.ok(!known.has({ id: "9", name: "MSG (Remix)", artistName: "SZA" }));
  assert.ok(!known.has({ id: "9", name: "\u3046\u3048", artistName: "Aimyon" }));
});

test("releaseKey: clean and explicit versions are one release, a deluxe edition isn't", () => {
  const r = { name: "Album", artistName: "The Weeknd", releaseDate: "2026-12-01" };
  assert.equal(releaseKey(r), releaseKey({ ...r }));
  assert.notEqual(releaseKey(r), releaseKey({ ...r, name: "Album (Deluxe)" }));
});
