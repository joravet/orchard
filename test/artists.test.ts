import { test } from "node:test";
import assert from "node:assert/strict";
import { addedCount, artistKey, indexPlaylist, pickSearchHit, scanDue, splitArtistNames, topArtists, voteArtist } from "../src/ui/lib/artists.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

test("splitArtistNames handles features and lists", () => {
  assert.deepEqual(splitArtistNames("Justice, Tame Impala, SZA & King Gizzard & The Lizard Wizard"), [
    "Justice",
    "Tame Impala",
    "SZA",
    "King Gizzard",
    "The Lizard Wizard",
  ]);
  assert.deepEqual(splitArtistNames("Dahi feat. Kendrick Lamar"), ["Dahi", "Kendrick Lamar"]);
  assert.deepEqual(splitArtistNames("Mumford & Sons"), ["Mumford", "Sons"]); // known limitation, harmless for counting
});

test("artistKey normalizes", () => {
  assert.equal(artistKey("The Weeknd"), artistKey("weeknd"));
  assert.equal(artistKey("Beyoncé"), artistKey("BEYONCE"));
});

const song = (artistName: string): Resource => ({ id: Math.random().toString(), type: "library-songs", attributes: { artistName } });

test("topArtists counts each artist on a song once, with features", () => {
  const tracks = [
    ...Array.from({ length: 6 }, () => song("Frank Ocean")),
    ...Array.from({ length: 4 }, () => song("Kendrick Lamar")),
    song("Dahi feat. Kendrick Lamar"),
    song("Kendrick Lamar & SZA"),
    song("Various Artists"),
  ];
  const top = topArtists(tracks, 6);
  assert.deepEqual(top.map((a) => [a.name, a.count]), [
    ["Frank Ocean", 6],
    ["Kendrick Lamar", 6],
  ]);
  // Full credits count too, so band names with "&" survive.
  const bands = topArtists(Array.from({ length: 6 }, () => song("Mumford & Sons")), 6).map((a) => a.name);
  assert.ok(bands.includes("Mumford & Sons"));
});

test("scanDue: Fridays, catch-up after a week, not twice a day", () => {
  const fri = new Date(2026, 9, 23, 10); // Fri Oct 23 2026
  const thu = new Date(2026, 9, 22, 10);
  assert.equal(scanDue(null, thu), true);
  assert.equal(scanDue(new Date(2026, 9, 21).getTime(), thu), false);
  assert.equal(scanDue(new Date(2026, 9, 21).getTime(), fri), true);
  assert.equal(scanDue(new Date(2026, 9, 23, 8).getTime(), fri), false);
  assert.equal(scanDue(new Date(2026, 9, 10).getTime(), thu), true);
});

test("addedCount matches by catalog id or by song name + artist", () => {
  const playlist: Resource[] = [
    { id: "i.1", type: "library-songs", attributes: { name: "Alpha", artistName: "Frank Ocean", playParams: { id: "i.1", kind: "song", catalogId: "100" } } },
    { id: "i.2", type: "library-songs", attributes: { name: "Beta (feat. SZA)", artistName: "Frank Ocean" } },
  ];
  const idx = indexPlaylist(playlist);
  const release = {
    artistName: "Frank Ocean",
    tracks: [
      { id: "100", name: "Alpha" },
      { id: "101", name: "Beta" },
      { id: "102", name: "Gamma" },
    ],
  };
  assert.equal(addedCount(release, idx), 2);
  assert.equal(addedCount({ artistName: "Frank Ocean" }, idx), null);
  assert.equal(addedCount({ artistName: "Someone Else", tracks: [{ id: "9", name: "Beta" }] }, idx), 0);
});

test("voteArtist picks the artist credited on your songs (LiSA, not LISA)", () => {
  const songs = [
    [{ id: "lisa-jp", name: "LiSA" }],
    [{ id: "lisa-jp", name: "LiSA" }, { id: "uru", name: "Uru" }],
    [{ id: "other", name: "Someone" }],
  ];
  assert.equal(voteArtist(artistKey("LiSA"), songs), "lisa-jp");
  assert.equal(voteArtist(artistKey("Nobody"), songs), null);
});

test("pickSearchHit prefers the exact spelling", () => {
  const hits = [
    { id: "lisa-kr", name: "LISA" },
    { id: "lisa-jp", name: "LiSA" },
  ];
  assert.equal(pickSearchHit("LiSA", hits), "lisa-jp");
  assert.equal(pickSearchHit("LISA", hits), "lisa-kr");
  assert.equal(pickSearchHit("Lisa", hits), "lisa-kr");
  assert.equal(pickSearchHit("Nope", hits), null);
});

test("groupByLetter: ignores The and accents, # last", async () => {
  const { groupByLetter } = await import("../src/ui/lib/artists.ts");
  const names = ["88 Keys", "The Night Ferries", "Ångström", "The The", "藤井 風", "ado", "Theo", "Nao"];
  const groups = groupByLetter(names.map((name, i) => ({ id: String(i), type: "library-artists", attributes: { name } })));
  assert.deepEqual(
    groups.map((g) => [g.letter, g.items.map((a) => a.attributes?.name)]),
    [
      ["A", ["ado", "Ångström"]],
      ["N", ["Nao", "The Night Ferries"]],
      ["T", ["The The", "Theo"]],
      ["#", ["88 Keys", "藤井 風"]],
    ]
  );
});
