/**
 * Friends: your Apple Music profile, the people you follow and what they've
 * been listening to. Uses the same endpoints music.apple.com uses:
 *
 *   GET  /v1/me/social/profile                         (you, without includes)
 *   GET  /v1/me/social/profile/followees | /followers  (at most 50 at a time)
 *   GET  /v1/me/social/profile/pending-followers       (Apple's own apps only)
 *   GET  /v1/social/{sf}/social-profiles?ids=…&include=listening-to,shared-playlists,…
 *   POST/DELETE /v1/me/social/profile/followees        (follow / unfollow)
 *   POST /v1/me/social/profile/followers               (accept a request)
 *   DELETE /v1/me/social/profile/pending-followers     (decline a request)
 *   GET  /v1/social/{sf}/search?term=…&types=social-profiles
 *
 * Apple answers some of these only when its own apps sign them (400, code
 * 40013). Those parts are marked in `gaps` and the page says so.
 *
 * Everything shows from the last copy (IndexedDB) first and refreshes in the
 * background. Someone without an Apple Music profile gets a clear "set one
 * up" state rather than an error.
 */
import { checkApi, mk, storefront } from "../musickit/bridge";
import type { ApiPage, MusicKitInstance } from "../musickit/types";
import { cacheGet, cacheSet } from "../lib/cache";
import { chunk, collectProfiles, gapOf, isSignatureRefusal, loadMyProfile, normalize, toFriend, type Friend, type SocialGaps } from "../lib/social";
import { createStore } from "./store";

export type { Friend } from "../lib/social";

type SocialState = {
  status: "idle" | "loading" | "ready" | "noProfile" | "error";
  me: Friend | null;
  following: Friend[];
  followers: Friend[];
  pending: Friend[];
  /** Parts Apple refused or that didn't load, so an empty list isn't mistaken for "nobody". */
  gaps: SocialGaps;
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
  gaps: {},
  error: null,
  refreshing: false,
  updatedAt: 0,
});

const statusOf = (err: unknown) => (err as { status?: number })?.status;

function reasonOf(err: unknown): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "You're offline.";
  if (isSignatureRefusal(err)) return "Apple only allows this in its own apps.";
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

/** Apple's own code from an error body ("40013"), which says more than the HTTP status. */
function errorCodeIn(text: string): string | undefined {
  try {
    return (JSON.parse(text) as { errors?: { code?: string }[] }).errors?.[0]?.code;
  } catch {
    return undefined;
  }
}

/**
 * A request exactly as music.apple.com makes it for social endpoints: its
 * cookies (credentials: "include"), the language and platform=web parameters,
 * and the developer + user tokens. Social endpoints refuse requests without
 * them; the plain helper used for playlist edits sends neither cookies nor
 * those parameters.
 */
async function socialFetch<T = ApiPage>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string> = {}, body?: unknown): Promise<T | undefined> {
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
      // Asking again without MusicKit can't add the signature Apple wants.
      if (isSignatureRefusal(err)) throw err;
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
    throw Object.assign(new Error(`${method} ${url.pathname} failed: ${res.status}`), { status: res.status, errorCode: errorCodeIn(text) });
  }
  if (!text) return undefined;
  const parsed = JSON.parse(text) as T;
  return normalize(parsed);
}

/** Profiles with what they're listening to, 100 at a time. Profiles that fail to load keep their basic info. */
async function withListening(people: Friend[]): Promise<{ people: Friend[]; gap?: "signed" | "failed" }> {
  if (!people.length) return { people };
  let gap: "signed" | "failed" | undefined;
  const full = new Map<string, Friend>();
  for (const ids of chunk(people.map((p) => p.id))) {
    try {
      const body = await socialFetch("GET", `/v1/social/${storefront()}/social-profiles`, { ids: ids.join(","), include: "listening-to,shared-playlists", extend: "followState" });
      for (const r of body?.data ?? []) full.set(r.id, toFriend(r));
    } catch (err) {
      console.warn("[orchard] friends: couldn't load what friends are playing", err);
      gap = gapOf(err);
      if (gap === "signed") break;
    }
  }
  const merged = people.map((p) => {
    const f = full.get(p.id);
    return f ? { ...p, ...f, name: f.name || p.name, artwork: f.artwork ?? p.artwork } : p;
  });
  return { people: merged, gap };
}

let loading: Promise<void> | null = null;
/** Apple refused the follow requests for want of a signature: don't ask again until Orchard restarts. */
let pendingRefused = false;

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
      const profile = await loadMyProfile((path, params) => socialFetch("GET", path, params), { skipPending: pendingRefused });
      if (!profile) {
        socialStore.set({ status: "noProfile", me: null, following: [], followers: [], pending: [], gaps: {}, error: null, refreshing: false, updatedAt: Date.now() });
        return;
      }
      const gaps = { ...profile.gaps };
      if (gaps.pending === "signed") pendingRefused = true;
      // A list that failed part-way shouldn't replace a fuller copy from before.
      const before = socialStore.get();
      const keep = (part: "following" | "followers" | "pending") =>
        gaps[part] === "failed" && before.me?.id === profile.me.id && before[part].length > profile[part].length ? before[part] : profile[part];
      const { people: following, gap } = await withListening(keep("following"));
      if (gap) gaps.listening = gap;
      const next = { me: profile.me, following, followers: keep("followers"), pending: keep("pending"), gaps, updatedAt: Date.now() };
      socialStore.set({ ...next, status: "ready", error: null, refreshing: false });
      void cacheSet(CACHE_KEY, next);
    } catch (err) {
      const code = statusOf(err);
      if (code === 404) {
        // No Apple Music profile on this account.
        socialStore.set({ status: "noProfile", me: null, following: [], followers: [], pending: [], gaps: {}, error: null, refreshing: false, updatedAt: Date.now() });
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

/** One person's public profile (with listening, shared playlists and counts). */
export async function loadProfile(id: string): Promise<Friend | null> {
  const path = `/v1/social/${storefront()}/social-profiles`;
  try {
    const r = (await socialFetch("GET", path, { ids: id, include: "followers,followees,shared-playlists,listening-to", extend: "followState" }))?.data?.[0];
    return r ? toFriend(r) : null;
  } catch (err) {
    if (!isSignatureRefusal(err)) throw err;
  }
  // Apple wants the full request signed: show who they are without what they play.
  const r = (await socialFetch("GET", path, { ids: id }))?.data?.[0];
  return r ? { ...toFriend(r), limited: true } : null;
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
