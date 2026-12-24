/**
 * Pure helpers for Apple Music's social profiles (no MusicKit access, so they
 * can be unit-tested). Response shapes follow what music.apple.com itself
 * requests: /v1/me/social/profile and /v1/social/{sf}/social-profiles, with
 * relationships followers, followees, pending-followers, shared-playlists and
 * listening-to, plus the followState attribute.
 */
import type { ApiPage, Resource } from "../musickit/types";
import { isNotFound } from "./paging.ts";
import { splitNext } from "./queue.ts";

export type FollowState = "following" | "notFollowing" | "requested" | "blocked" | "blockedBy" | "self";

export type Friend = {
  id: string;
  name: string;
  handle?: string;
  /** Artwork URL template ({w}x{h}). */
  artwork?: string;
  isPrivate?: boolean;
  followState?: FollowState;
  /** Albums / playlists / stations they've been playing (newest first, as Apple returns them). */
  listening: Resource[];
  sharedPlaylists: Resource[];
  followers?: number;
  following?: number;
  /** Apple refused what they play and share, so an empty list doesn't mean they share nothing. */
  limited?: boolean;
};

/** Parts of the Friends page that can be missing on their own. */
export type SocialPart = "following" | "followers" | "pending" | "listening";
/**
 * "signed": Apple only answers its own apps. "failed": an ordinary error,
 * worth another try. "unclear": Apple answered, but without a list (or with
 * fewer people than it counts), so someone may be missing.
 */
export type SocialGaps = Partial<Record<SocialPart, "signed" | "failed" | "unclear">>;

/** Apple's lists of people answer at most 50 at a time (more is a 400, code 40005). */
export const SOCIAL_PAGE = 50;
const MAX_PAGES = 100;

/**
 * Apple wants some social requests signed by its own apps (400, code 40013).
 * Orchard can't sign them and doesn't try: that part is shown as unavailable.
 */
export function isSignatureRefusal(err: unknown): boolean {
  return (err as { errorCode?: unknown } | null)?.errorCode === "40013";
}

export const gapOf = (err: unknown): "signed" | "failed" => (isSignatureRefusal(err) ? "signed" : "failed");

export type SocialGet = (path: string, params: Record<string, string>) => Promise<ApiPage | undefined>;

/**
 * Everyone in one of your lists, page by page. If a page fails, what came
 * before it is kept along with the error. `unclear` says why the answer can't
 * be trusted to be everyone; only a real empty list counts as "nobody".
 */
export async function loadPeople(get: SocialGet, path: string): Promise<{ people: Friend[]; error?: unknown; unclear?: string }> {
  const people = new Map<string, Friend>();
  let total = 0;
  let at: { path: string; params: Record<string, string> } = { path, params: {} };
  try {
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await get(at.path, { ...at.params, limit: String(SOCIAL_PAGE) });
      if (!Array.isArray(page?.data)) return { people: [...people.values()], unclear: `no list in the answer (it has: ${Object.keys(page ?? {}).join(", ") || "nothing"})` };
      total = Math.max(total, page.meta?.total ?? 0);
      for (const r of page.data) people.set(r.id, toFriend(r));
      if (!page.next) break;
      at = splitNext(page.next);
    }
  } catch (error) {
    // Could be a list with nobody in it, or one Orchard can't reach.
    if (isNotFound(error)) return { people: [...people.values()], unclear: "404" };
    return { people: [...people.values()], error };
  }
  if (people.size < total) return { people: [...people.values()], unclear: `${people.size} of ${total} people` };
  return { people: [...people.values()] };
}

export type MyProfile = { me: Friend; following: Friend[]; followers: Friend[]; pending: Friend[]; gaps: SocialGaps };

/**
 * Your profile and its lists, each from its own endpoint, so a part Apple
 * refuses can't hide the rest. The profile is asked for without includes:
 * the combined request music.apple.com makes needs Apple's signature.
 * Null when the account has no profile; throws when the profile itself fails.
 */
export async function loadMyProfile(get: SocialGet, opts: { skipPending?: boolean } = {}): Promise<MyProfile | null> {
  const base = "/v1/me/social/profile";
  const r = (await get(base, {}))?.data?.[0];
  if (!r) return null;
  const gaps: SocialGaps = {};
  const list = async (part: SocialPart, path: string) => {
    const { people, error, unclear } = await loadPeople(get, path);
    if (unclear) {
      gaps[part] = "unclear";
      console.warn(`[orchard] friends: ${path} gave an unclear answer: ${unclear}`);
    }
    if (error !== undefined) {
      gaps[part] = gapOf(error);
      console.warn(`[orchard] friends: ${path} is ${gaps[part] === "signed" ? "only available to Apple's own apps" : "not loading"}`, error);
    }
    return people;
  };
  if (opts.skipPending) gaps.pending = "signed";
  const [following, followers, pending] = await Promise.all([
    list("following", `${base}/followees`),
    list("followers", `${base}/followers`),
    opts.skipPending ? [] : list("pending", `${base}/pending-followers`),
  ]);
  return { me: { ...toFriend(r), followState: "self" }, following, followers, pending, gaps };
}

type Rel = { data?: Resource[]; meta?: { total?: number } };

/** A social-profiles resource as a Friend. Missing relationships stay empty. */
export function toFriend(r: Resource): Friend {
  const a = (r.attributes ?? {}) as Record<string, unknown>;
  const rel = (r.relationships ?? {}) as Record<string, Rel | undefined>;
  const art = a.artwork as { url?: string } | undefined;
  const list = (k: string) => (rel[k]?.data ?? []).filter((x) => x && x.id);
  const count = (k: string) => (rel[k] ? (rel[k]!.meta?.total ?? rel[k]!.data?.length) : undefined);
  return {
    id: r.id,
    name: typeof a.name === "string" && a.name ? a.name : typeof a.handle === "string" ? `@${a.handle}` : "Apple Music listener",
    handle: typeof a.handle === "string" ? a.handle : undefined,
    artwork: art?.url,
    isPrivate: a.isPrivate === true,
    followState: typeof a.followState === "string" ? (a.followState as FollowState) : undefined,
    listening: list("listening-to"),
    sharedPlaylists: list("shared-playlists"),
    followers: count("followers"),
    following: count("followees"),
  };
}

/** Every social-profiles resource anywhere in a response (search results are grouped in ways that vary). */
export function collectProfiles(body: unknown): Resource[] {
  const out = new Map<string, Resource>();
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object" || depth > 8 || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const r = v as Partial<Resource>;
    if (r.type === "social-profiles" && typeof r.id === "string" && r.attributes && !out.has(r.id)) out.set(r.id, r as Resource);
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(body, 0);
  return [...out.values()];
}

/**
 * "Friends are listening to": what the people you follow have been playing,
 * one entry per album/playlist (the first friend who played it wins), in the
 * order each friend's list gives, interleaved so one busy friend doesn't fill
 * the whole row.
 */
export function friendsListening(friends: Friend[], max = 24): { item: Resource; friend: Friend }[] {
  const out: { item: Resource; friend: Friend }[] = [];
  const seen = new Set<string>();
  const depth = Math.max(0, ...friends.map((f) => f.listening.length));
  for (let i = 0; i < depth && out.length < max; i++) {
    for (const f of friends) {
      const item = f.listening[i];
      if (!item || seen.has(`${item.type}:${item.id}`)) continue;
      seen.add(`${item.type}:${item.id}`);
      out.push({ item, friend: f });
      if (out.length >= max) break;
    }
  }
  return out;
}

/** Split ids into request-sized groups (Apple's web player asks for at most 100 profiles at once). */
export function chunk<T>(items: T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Responses may come as a "resources map" (data holds only {id,type} and the
 * real objects sit in body.resources[type][id]). Resolve those references so
 * the rest of the code always sees full resources with their relationships.
 */
export function normalize<T>(body: T): T {
  const b = body as { data?: Resource[]; resources?: Record<string, Record<string, Resource>> };
  const map = b?.resources;
  // No data at all stays that way: it isn't the same as an empty list.
  if (!map || typeof map !== "object" || !Array.isArray(b.data)) return body;
  const seen = new Map<string, Resource>();
  const resolve = (r: Resource, depth: number): Resource => {
    const full = map[r.type]?.[r.id];
    if (!full || depth > 3) return r;
    const key = `${r.type}:${r.id}`;
    if (seen.has(key)) return seen.get(key)!;
    const out: Resource = { ...full, relationships: undefined };
    seen.set(key, out);
    const rels = full.relationships ?? {};
    out.relationships = Object.fromEntries(Object.entries(rels).map(([k, v]) => [k, v ? { ...v, data: (v.data ?? []).map((x) => resolve(x, depth + 1)) } : v]));
    return out;
  };
  return { ...b, data: b.data.map((r) => resolve(r, 0)) } as T;
}

