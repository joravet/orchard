import { test } from "node:test";
import assert from "node:assert/strict";
import { MembershipIndex, catalogIdOf, filterTracks, libraryIdOf, sameSong, trackKeys } from "../src/ui/lib/ids.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const lib = (id: string, catalogId?: string, name = id, artistName = "A", albumName = "B"): Resource => ({
  id,
  type: "library-songs",
  attributes: { name, artistName, albumName, playParams: { id, kind: "song", isLibrary: true, catalogId } },
});
const cat = (id: string): Resource => ({ id, type: "songs", attributes: { name: id, playParams: { id, kind: "song" } } });

test("ids are read from library and catalog shapes", () => {
  assert.equal(libraryIdOf(lib("i.1", "100")), "i.1");
  assert.equal(catalogIdOf(lib("i.1", "100")), "100");
  assert.equal(catalogIdOf(cat("200")), "200");
  assert.equal(libraryIdOf(cat("200")), undefined);
  assert.deepEqual(trackKeys(lib("i.1", "100")), ["c:100", "l:i.1"]);
});

test("same song matches across library and catalog ids", () => {
  assert.ok(sameSong(lib("i.1", "100"), cat("100")));
  assert.ok(!sameSong(lib("i.1", "100"), cat("101")));
});

test("membership index finds every playlist containing a song", () => {
  const idx = new MembershipIndex();
  idx.setPlaylist("p.a", [lib("i.1", "100"), lib("i.2", "200")]);
  idx.setPlaylist("p.b", [lib("i.2", "200")]);
  idx.setPlaylist("p.c", [lib("i.3")]); // library-only upload, no catalog id

  assert.deepEqual([...idx.playlistsFor(cat("200")).keys()].sort(), ["p.a", "p.b"]);
  assert.deepEqual([...idx.playlistsFor(lib("i.3")).keys()], ["p.c"]);
  // The entry tells us the id to delete inside that playlist.
  assert.deepEqual(idx.playlistsFor(cat("100")).get("p.a"), { id: "i.1", type: "library-songs" });

  // Re-indexing a playlist replaces its old contents.
  idx.setPlaylist("p.b", [lib("i.1", "100")]);
  assert.deepEqual([...idx.playlistsFor(cat("200")).keys()], ["p.a"]);
  assert.deepEqual([...idx.playlistsFor(cat("100")).keys()].sort(), ["p.a", "p.b"]);
  assert.ok(idx.isIndexed("p.b"));
  idx.clearPlaylist("p.b");
  assert.ok(!idx.isIndexed("p.b"));
});

test("in-playlist search matches title/artist/album, any order, accents and case", () => {
  const list = [
    lib("i.1", "1", "Café del Mar", "Energy 52", "Trance"),
    lib("i.2", "2", "なんとなく。", "SHISHAMO", "なんとなく。"),
    lib("i.3", "3", "Ready for You", "midwxst", "E3"),
  ];
  assert.deepEqual(filterTracks(list, "cafe").map((t) => t.id), ["i.1"]);
  assert.deepEqual(filterTracks(list, "shishamo").map((t) => t.id), ["i.2"]);
  assert.deepEqual(filterTracks(list, "なんとなく").map((t) => t.id), ["i.2"]);
  assert.deepEqual(filterTracks(list, "e3 READY").map((t) => t.id), ["i.3"]);
  assert.equal(filterTracks(list, "  ").length, 3);
});

test("in-playlist search: words match word starts, phrase-at-start ranks first", () => {
  const list = [
    lib("i.1", "1", "Something For Me", "Summer Walker", "Over It"),
    lib("i.2", "2", "Sum Wrong", "Morray", "Street Sermons"),
    lib("i.3", "3", "Me or Sum (feat. Future & Lil Baby)", "Nardo Wick", "Me or Sum - Single"),
    lib("i.4", "4", "Love Me or Leave Me", "Sumner", "Ballads"),
    lib("i.5", "5", "Don't Stop", "Fleetwood Mac", "Rumours"),
  ];
  // "me" no longer matches inside "Something", "or" not inside "For"/"Morray"
  assert.deepEqual(filterTracks(list, "me or sum").map((t) => t.id), ["i.3", "i.4"]);
  assert.deepEqual(filterTracks(list, "dont st").map((t) => t.id), ["i.5"]);
  assert.deepEqual(filterTracks(list, "sum").map((t) => t.id), ["i.2", "i.1", "i.4", "i.3"]);
});
