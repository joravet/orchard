/**
 * Friends: your Apple Music profile, the people you follow and what they've
 * been listening to. Uses the same endpoints music.apple.com uses:
 *
 *   GET  /v1/me/social/profile?include=followers,followees,pending-followers,…
 *   GET  /v1/social/{sf}/social-profiles?ids=…&include=listening-to,shared-playlists,…
 *   POST/DELETE /v1/me/social/profile/followees        (follow / unfollow)
 *   POST /v1/me/social/profile/followers               (accept a request)
 *   DELETE /v1/me/social/profile/pending-followers     (decline a request)
 *   GET  /v1/social/{sf}/search?term=…&types=social-profiles
 *
 * Everything shows from the last copy (IndexedDB) first and refreshes in the
 * background. Someone without an Apple Music profile gets a clear "set one
 * up" state rather than an error.
 */
import { checkApi, mk, storefront } from "../musickit/bridge";
import type { MusicKitInstance, Resource } from "../musickit/types";
import { cacheGet, cacheSet } from "../lib/cache";
import { chunk, collectProfiles, normalize, toFriend, type Friend } from "../lib/social";
import { createStore } from "./store";

export type { Friend } from "../lib/social";

type SocialState = {
  status: "idle" | "loading" | "ready" | "noProfile" | "error";
  me: Friend | null;
  following: Friend[];
  followers: Friend[];
  pending: Friend[];
  /** Plain-language reason when status is "error". */
  error: string | null;
  refreshing: boolean;
  updatedAt: number;
};

const CACHE_KEY = "social.v1";
export const socialStore = createStore<SocialState>({
  status: "idle",
  me: null,
  following: [],
  followers: [],
  pending: [],
  error: null,
  refreshing: false,
  updatedAt: 0,
});

type Body = { data?: Resource[]; resources?: Record<string, Record<string, Resource>> };
const statusOf = (err: unknown) => (err as { status?: number })?.status;

function reasonOf(err: unknown): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "You're offline.";
  const s = statusOf(err);
  if (s === 401 || s === 403) return `Apple Music didn't allow this (error ${s}). Try signing out and in again.`;
  if (s === 429) return "Apple Music is busy. Try again in a moment.";
  // The code (or "no response") helps tell a server refusal from a network problem.
  return s ? `Apple Music answered with error ${s}.` : "Apple Music didn't answer (no response).";
}

type Tokens = { developerToken?: string; musicUserToken?: string; api?: { language?: string } };

function cookie(name: string): string | null {
  const hit = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null;
}

/**
 * A request exactly as music.apple.com makes it for social endpoints: its
 * cookies (credentials: "include"), the language and platform=web parameters,
 * and the developer + user tokens. Social endpoints refuse requests without
 * them; the plain helper used for playlist edits sends neither cookies nor
 * those parameters.
 */
async function socialFetch<T = Body>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string> = {}, body?: unknown): Promise<T | undefined> {
  const m = mk() as MusicKitInstance & Tokens;
  const dev = m.developerToken;
  const user = m.musicUserToken || cookie("media-user-token") || undefined;
  if (!dev) {
    // No raw tokens (the dev mock): MusicKit's own client.
    const res = checkApi(await m.api.music(path, params, method === "GET" ? undefined : { fetchOptions: { method, body: body === undefined ? undefined : JSON.stringify(body) } }), path);
    return normalize(res?.data as T);
  }
  if (method === "GET") {
    // Reads: MusicKit's own API client first. It's Apple's code and already
    // sends the cookies, language and platform the web player sends.
    try {
      const res = checkApi(await m.api.music(path, params), path);
      return normalize(res?.data as T);
    } catch (err) {
      const code = statusOf(err);
      console.warn(`[orchard] friends: MusicKit GET ${path} failed${code ? ` (${code})` : ""}; retrying directly`, err);
    }
  }
  const url = new URL(path, "https://amp-api.music.apple.com");
  const lang = m.api?.language || document.documentElement.lang || navigator.language || "en-US";
  for (const [k, v] of Object.entries({ l: lang, platform: "web", ...params })) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "include",
      headers: {
        Authorization: `Bearer ${dev}`,
        ...(user ? { "media-user-token": user } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw Object.assign(new Error(`${method} ${url.pathname}: no response (${String(err)})`), { status: 0 });
  }
  const text = res.status === 204 ? "" : await res.text().catch(() => "");
  if (!res.ok) {
    console.warn(`[orchard] friends: ${method} ${url.pathname} -> ${res.status}`, text.slice(0, 300));
    throw Object.assign(new Error(`${method} ${url.pathname} failed: ${res.status}`), { status: res.status });
  }
  if (!text) return undefined;
  const parsed = JSON.parse(text) as T;
  return normalize(parsed);
}

/** Profiles with what they're listening to, 100 at a time. Profiles that fail to load keep their basic info. */
async function withListening(people: Friend[]): Promise<Friend[]> {
  if (!people.length) return people;
  const full = new Map<string, Friend>();
  for (const ids of chunk(people.map((p) => p.id))) {
    try {
      const body = await socialFetch("GET", `/v1/social/${storefront()}/social-profiles`, { ids: ids.join(","), include: "listening-to,shared-playlists", extend: "followState" });
      for (const r of body?.data ?? []) full.set(r.id, toFriend(r));
    } catch (err) {
      console.warn("[orchard] friends: couldn't load what friends are playing", err);
    }
  }
  return people.map((p) => {
    const f = full.get(p.id);
    return f ? { ...p, ...f, name: f.name || p.name, artwork: f.artwork ?? p.artwork } : p;
  });
}

let loading: Promise<void> | null = null;

/** Load (or refresh) your profile and friends. Cached copy first; at most every 2 minutes unless forced. */
export function loadSocial(opts: { force?: boolean } = {}): Promise<void> {
  if (loading) return loading;
  const s = socialStore.get();
  if (!opts.force && s.status === "ready" && Date.now() - s.updatedAt < 120_000) return Promise.resolve();
  loading = (async () => {
    if (s.status === "idle") {
      const cached = await cacheGet<Omit<SocialState, "status" | "error" | "refreshing">>(CACHE_KEY);
      if (cached?.me && socialStore.get().status === "idle") socialStore.set({ ...cached, status: "ready" });
      else socialStore.set({ status: "loading" });
    }
    socialStore.set({ refreshing: true });
    try {
      const profile = await loadMyProfile();
      if (!profile) {
        socialStore.set({ status: "noProfile", me: null, following: [], followers: [], pending: [], error: null, refreshing: false, updatedAt: Date.now() });
        return;
      }
      const following = await withListening(profile.following);
      const next = { me: profile.me, following, followers: profile.followers, pending: profile.pending, updatedAt: Date.now() };
      socialStore.set({ ...next, status: "ready", error: null, refreshing: false });
      void cacheSet(CACHE_KEY, next);
    } catch (err) {
      const code = statusOf(err);
      if (code === 404) {
        // No Apple Music profile on this account.
        socialStore.set({ status: "noProfile", me: null, following: [], followers: [], pending: [], error: null, refreshing: false, updatedAt: Date.now() });
        return;
      }
      console.warn("[orchard] friends: couldn't load your profile", err);
      // Keep showing the last copy when there is one.
      socialStore.set({ status: socialStore.get().me ? "ready" : "error", error: reasonOf(err), refreshing: false });
    }
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/**
 * Your profile and its lists. First the one request music.apple.com makes
 * (profile + relationships). If Apple refuses that combination, the bare
 * profile and then each list from its own endpoint, so one unsupported
 * part can't hide everything.
 */
async function loadMyProfile(): Promise<{ me: Friend; following: Friend[]; followers: Friend[]; pending: Friend[] } | null> {
  const fromRel = (r: Resource, k: string) => (r.relationships?.[k]?.data ?? []).map(toFriend);
  try {
    const body = await socialFetch("GET", "/v1/me/social/profile", { include: "followers,followees,pending-followers,shared-playlists,listening-to", extend: "pendingFollowersCount,followState" });
    const r = body?.data?.[0];
    if (!r) return null;
    return { me: toFriend(r), following: fromRel(r, "followees"), followers: fromRel(r, "followers"), pending: fromRel(r, "pending-followers") };
  } catch (err) {
    const code = statusOf(err);
    if (code === 404 || !code || code === 401 || code === 403) throw err;
    console.warn(`[orchard] friends: full profile request refused (${code}); loading it piece by piece`);
  }
  const body = await socialFetch("GET", "/v1/me/social/profile");
  const r = body?.data?.[0];
  if (!r) return null;
  const list = async (path: string) => {
    try {
      const b = await socialFetch("GET", path, { limit: "100" });
      return (b?.data ?? []).map(toFriend);
    } catch (e) {
      console.warn(`[orchard] friends: couldn't load ${path}`, e);
      return [];
    }
  };
  const [following, followers, pending] = await Promise.all([list("/v1/me/social/profile/followees"), list("/v1/me/social/profile/followers"), list("/v1/me/social/profile/pending-followers")]);
  return { me: toFriend(r), following, followers, pending };
}

/** One person's public profile (with listening, shared playlists and counts). */
export async function loadProfile(id: string): Promise<Friend | null> {
  const body = await socialFetch("GET", `/v1/social/${storefront()}/social-profiles`, { ids: id, include: "followers,followees,shared-playlists,listening-to", extend: "followState" });
  const r = body?.data?.[0];
  return r ? toFriend(r) : null;
}

const ref = (id: string) => ({ data: [{ id, type: "social-profiles" }] });

/** Follow someone (a private profile becomes a request). Returns the new follow state. */
export async function follow(id: string, isPrivate?: boolean): Promise<"following" | "requested"> {
  await socialFetch("POST", "/v1/me/social/profile/followees", {}, ref(id));
  void loadSocial({ force: true });
  return isPrivate ? "requested" : "following";
}

export async function unfollow(id: string): Promise<void> {
  await socialFetch("DELETE", "/v1/me/social/profile/followees", {}, ref(id));
  socialStore.set({ following: socialStore.get().following.filter((f) => f.id !== id) });
  void loadSocial({ force: true });
}

/** Answer a follow request. */
export async function answerRequest(id: string, accept: boolean): Promise<void> {
  if (accept) await socialFetch("POST", "/v1/me/social/profile/followers", {}, ref(id));
  else await socialFetch("DELETE", "/v1/me/social/profile/pending-followers", {}, ref(id));
  socialStore.set({ pending: socialStore.get().pending.filter((f) => f.id !== id) });
  void loadSocial({ force: true });
}

/** Find people by name or handle. */
export async function searchPeople(term: string): Promise<Friend[]> {
  const q = term.trim();
  if (!q) return [];
  const body = await socialFetch<unknown>("GET", `/v1/social/${storefront()}/search`, { term: q, limit: "21", types: "social-profiles" });
  return collectProfiles(body).map(toFriend);
}

export { reasonOf as socialErrorText };
