import { test } from "node:test";
import assert from "node:assert/strict";
import { chunk, collectProfiles, friendsListening, toFriend } from "../src/ui/lib/social.ts";
import type { Resource } from "../src/ui/musickit/types.ts";

const album = (id: string): Resource => ({ id, type: "albums", attributes: { name: `Album ${id}` } });

test("toFriend: attributes, relationships and counts", () => {
  const f = toFriend({
    id: "sp.1",
    type: "social-profiles",
    attributes: { name: "Mia", handle: "miat", isPrivate: true, followState: "following", artwork: { url: "https://x/{w}x{h}bb.jpg" } } as never,
    relationships: {
      "listening-to": { data: [album("1"), album("2")] },
      "shared-playlists": { data: [] },
      followers: { data: [], meta: { total: 12 } } as never,
      followees: { data: [album("x")] },
    },
  });
  assert.equal(f.name, "Mia");
  assert.equal(f.handle, "miat");
  assert.equal(f.isPrivate, true);
  assert.equal(f.followState, "following");
  assert.equal(f.artwork, "https://x/{w}x{h}bb.jpg");
  assert.deepEqual(f.listening.map((x) => x.id), ["1", "2"]);
  assert.equal(f.followers, 12);
  assert.equal(f.following, 1);
});

test("toFriend: no name falls back to the handle; missing relationships stay empty", () => {
  const f = toFriend({ id: "sp.2", type: "social-profiles", attributes: { handle: "devp" } as never });
  assert.equal(f.name, "@devp");
  assert.deepEqual(f.listening, []);
  assert.equal(f.followers, undefined);
});

test("collectProfiles: finds profiles in grouped search results, once each", () => {
  const p = (id: string) => ({ id, type: "social-profiles", attributes: { name: id } });
  const body = { results: { top: { data: [p("a"), album("9")] }, "social-profiles": { data: [p("a"), p("b")] } } };
  assert.deepEqual(collectProfiles(body).map((x) => x.id), ["a", "b"]);
  assert.deepEqual(collectProfiles(null), []);
});

test("friendsListening: interleaves friends, skips repeats, caps the row", () => {
  const mk = (id: string, items: string[]) => toFriend({ id, type: "social-profiles", attributes: { name: id } as never, relationships: { "listening-to": { data: items.map(album) } } });
  const rows = friendsListening([mk("mia", ["1", "2", "3"]), mk("dev", ["4", "1"]), mk("sam", ["5"])]);
  assert.deepEqual(rows.map((r) => `${r.item.id}:${r.friend.id}`), ["1:mia", "4:dev", "5:sam", "2:mia", "3:mia"]);
  assert.equal(friendsListening([mk("a", ["1", "2", "3", "4"])], 2).length, 2);
  assert.deepEqual(friendsListening([]), []);
});

test("chunk: groups of 100 for profile requests", () => {
  const ids = Array.from({ length: 205 }, (_, i) => String(i));
  assert.deepEqual(chunk(ids).map((c) => c.length), [100, 100, 5]);
  assert.deepEqual(chunk([]), []);
});

test("normalize: resolves a resources-map response into full resources", async () => {
  const { normalize } = await import("../src/ui/lib/social.ts");
  const body = {
    data: [{ id: "sp.me", type: "social-profiles" }],
    resources: {
      "social-profiles": {
        "sp.me": { id: "sp.me", type: "social-profiles", attributes: { name: "Jackson" }, relationships: { followees: { data: [{ id: "sp.mia", type: "social-profiles" }] } } },
        "sp.mia": { id: "sp.mia", type: "social-profiles", attributes: { name: "Mia" }, relationships: { "listening-to": { data: [{ id: "1", type: "albums" }] } } },
      },
      albums: { "1": { id: "1", type: "albums", attributes: { name: "Album 1" } } },
    },
  };
  const out = normalize(body) as { data: Resource[] };
  const mia = out.data[0].relationships!.followees!.data![0];
  assert.equal(out.data[0].attributes?.name, "Jackson");
  assert.equal(mia.attributes?.name, "Mia");
  assert.equal(mia.relationships!["listening-to"]!.data![0].attributes?.name, "Album 1");
  // A plain response (no map) passes through unchanged.
  const plain = { data: [{ id: "x", type: "social-profiles" }] };
  assert.equal(normalize(plain), plain);
});
