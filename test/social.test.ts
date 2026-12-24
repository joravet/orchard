import { test } from "node:test";
import assert from "node:assert/strict";
import { socialRefusal } from "../src/dev/social-rules.ts";
import { chunk, collectProfiles, friendsListening, isSignatureRefusal, loadMyProfile, loadPeople, normalize as resolveMap, toFriend, type SocialGet } from "../src/ui/lib/social.ts";
import { apiError } from "../src/ui/lib/paging.ts";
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

/** An account with these many people in each list, behind Apple's rules. Records what was asked. */
function account(counts: { followees: number; followers: number }, failAt?: string, status = 500) {
  const asked: string[] = [];
  const get: SocialGet = async (path, params) => {
    const offset = Number(params.offset ?? 0);
    asked.push(`${path.replace("/v1/me/social/profile", "") || "/"}@${offset}`);
    const refused = socialRefusal(path, params);
    if (refused) throw apiError(path, refused);
    const kind = path.split("/").pop() as "profile" | keyof typeof counts;
    if (failAt === `${kind}@${offset}`) throw apiError(path, { status });
    if (kind === "profile") return { data: [{ id: "sp.me", type: "social-profiles", attributes: { name: "Me" } }] };
    const end = Math.min(offset + Number(params.limit), counts[kind]);
    const data = Array.from({ length: end - offset }, (_, i) => ({ id: `${kind}.${offset + i}`, type: "social-profiles", attributes: { name: "x" } }));
    return { data, next: end < counts[kind] ? `${path}?offset=${end}` : undefined };
  };
  return { get, asked };
}

test("Apple's refusals: limits above 50, and anything with follow requests", () => {
  const followees = "/v1/me/social/profile/followees";
  assert.equal(socialRefusal(followees, { limit: "100" })?.code, "40005");
  assert.equal(socialRefusal(followees, { limit: "50" }), null);
  assert.equal(socialRefusal("/v1/me/social/profile", {}), null);
  assert.equal(socialRefusal("/v1/me/social/profile", { include: "followers,followees,pending-followers" })?.code, "40013");
  assert.equal(socialRefusal("/v1/me/social/profile/pending-followers", { limit: "50" })?.code, "40013");
});

test("isSignatureRefusal: only Apple's signature code", () => {
  assert.equal(isSignatureRefusal(apiError("/x", { status: 400, code: "40013" })), true);
  assert.equal(isSignatureRefusal(apiError("/x", { status: 400, code: "40005" })), false);
  assert.equal(isSignatureRefusal(undefined), false);
});

test("loadMyProfile: every page of both lists under Apple's rules, follow requests marked as signed", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { get, asked } = account({ followees: 120, followers: 50 });
  const p = await loadMyProfile(get);
  assert.equal(p?.me.name, "Me");
  assert.equal(p?.following.length, 120);
  assert.equal(p?.followers.length, 50);
  assert.deepEqual(p?.pending, []);
  assert.deepEqual(p?.gaps, { pending: "signed" });
  assert.deepEqual(asked.filter((x) => x.startsWith("/followees")), ["/followees@0", "/followees@50", "/followees@100"]);
});

test("loadMyProfile: a page that fails keeps what came before and says so", async (t) => {
  t.mock.method(console, "warn", () => {});
  const p = await loadMyProfile(account({ followees: 120, followers: 3 }, "followees@50").get);
  assert.equal(p?.following.length, 50);
  assert.equal(p?.followers.length, 3);
  assert.deepEqual(p?.gaps, { following: "failed", pending: "signed" });
});

test("loadMyProfile: a 404 list is unclear, not nobody; you are always yourself", async (t) => {
  t.mock.method(console, "warn", () => {});
  const p = await loadMyProfile(account({ followees: 2, followers: 0 }, "followers@0", 404).get);
  assert.deepEqual(p?.followers, []);
  assert.deepEqual(p?.gaps, { followers: "unclear", pending: "signed" });
  assert.equal(p?.me.followState, "self");
});

test("loadMyProfile: skipPending doesn't ask again; a failing profile throws; no profile is null", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { get, asked } = account({ followees: 1, followers: 1 });
  assert.deepEqual((await loadMyProfile(get, { skipPending: true }))?.gaps, { pending: "signed" });
  assert.ok(!asked.some((x) => x.startsWith("/pending")));
  await assert.rejects(loadMyProfile(account({ followees: 1, followers: 1 }, "profile@0").get), { status: 500 });
  assert.equal(await loadMyProfile(async () => ({ data: [] })), null);
});

test("loadPeople: only a real empty list means nobody", async () => {
  const person = { id: "sp.1", type: "social-profiles" };
  const ask = (body: unknown) => loadPeople(async () => resolveMap(body) as never, "/x");
  assert.deepEqual(await ask({ data: [] }), { people: [] });
  assert.ok((await ask({ meta: {} })).unclear);
  assert.ok((await ask(undefined)).unclear);
  // Someone in the resources map, but no list pointing at them.
  assert.ok((await ask({ resources: { "social-profiles": { "sp.1": person } } })).unclear);
  // Apple counts more people than it sent.
  assert.ok((await ask({ data: [], meta: { total: 1 } })).unclear);
  // A person without attributes still shows, under a stand-in name.
  const bare = await ask({ data: [person], meta: { total: 1 } });
  assert.deepEqual(bare.people.map((p) => p.name), ["Apple Music listener"]);
  assert.equal(bare.unclear, undefined);
});
