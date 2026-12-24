/**
 * Friends: your Apple Music profile, people you follow and what they're
 * playing, follow requests, and finding people. Plus one person's profile.
 * Data and endpoints: state/social.ts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Artwork } from "../components/Artwork";
import { Shelf } from "../components/MediaCard";
import { Search } from "../components/icons";
import { friendsListening, type SocialGaps } from "../lib/social";
import { notify } from "../state/player";
import { navigate, setRouteTitle } from "../state/router";
import { answerRequest, follow, loadProfile, loadSocial, searchPeople, socialErrorText, socialStore, unfollow, type Friend } from "../state/social";
import { useStore } from "../state/store";
import { Loading, PageTitle } from "./common";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function Avatar({ f, size }: { f: Pick<Friend, "artwork" | "name">; size: number }) {
  return <Artwork template={f.artwork} size={size} seed={f.name} round className="friend-avatar" />;
}

/** What's missing from the page and why, in plain words. Null when everything loaded. */
function GapNote({ gaps }: { gaps: SocialGaps }) {
  const parts = [
    ["following", "who you follow"],
    ["followers", "your followers"],
    ["pending", "follow requests"],
    ["listening", "what friends are listening to"],
  ] as const;
  const named = (why: "signed" | "failed" | "unclear") => new Intl.ListFormat("en", { type: "conjunction" }).format(parts.filter(([k]) => gaps[k] === why).map(([, label]) => label));
  const signed = named("signed");
  const failed = named("failed");
  const unclear = named("unclear");
  if (!signed && !failed && !unclear) return null;
  return (
    <div className="friends-gaps muted" role="status">
      {signed && <p>Apple only shows {signed} in its own apps. Open Apple Music on your phone or Mac to see that.</p>}
      {failed && <p>Couldn't load {failed} just now. Refresh to try again.</p>}
      {unclear && <p>Apple Music didn't give a clear answer about {unclear}, so someone may be missing here. The Apple Music app has the full list.</p>}
    </div>
  );
}

export function FriendsView() {
  const s = useStore(socialStore);
  useEffect(() => void loadSocial(), []);

  const listening = useMemo(() => friendsListening(s.following), [s.following]);
  const whoPlayed = useMemo(() => new Map(listening.map((x) => [`${x.item.type}:${x.item.id}`, x.friend.name])), [listening]);

  if (s.status === "idle" || (s.status === "loading" && !s.me)) {
    return (
      <div className="page pad">
        <PageTitle>Friends</PageTitle>
        <Loading label="Loading your Apple Music profile…" />
      </div>
    );
  }

  if (s.status === "noProfile") {
    return (
      <div className="page pad">
        <PageTitle>Friends</PageTitle>
        <div className="friends-note">
          <h2>You don't have an Apple Music profile yet</h2>
          <p>
            Friends on Apple Music work through profiles. Set one up in the Apple Music app on your iPhone, iPad or Mac, then come back here to see
            who you follow and what they're listening to.
          </p>
          <button className="btn" onClick={() => void loadSocial({ force: true })}>
            Check again
          </button>
        </div>
      </div>
    );
  }

  if (s.status === "error" && !s.me) {
    return (
      <div className="page pad">
        <PageTitle>Friends</PageTitle>
        <div className="friends-note" role="alert">
          <h2>Couldn't load your friends</h2>
          <p>{s.error}</p>
          <button className="btn" onClick={() => void loadSocial({ force: true })}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const me = s.me!;
  return (
    <div className="page pad friends-page">
      <PageTitle
        actions={
          <button className="btn small-btn" onClick={() => void loadSocial({ force: true })} disabled={s.refreshing}>
            {s.refreshing ? "Updating…" : "Refresh"}
          </button>
        }
      >
        Friends
      </PageTitle>

      <button className="friends-me" onClick={() => navigate({ name: "friend", id: me.id })}>
        <Avatar f={me} size={72} />
        <span className="friends-me-text">
          <span className="friends-me-name">{me.name}</span>
          <span className="friends-me-meta">
            {[
              me.handle ? `@${me.handle}` : null,
              s.gaps.following ? null : plural(s.following.length, "following", "following"),
              s.gaps.followers ? null : plural(s.followers.length, "follower"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
      </button>
      {s.error && (
        <div className="shelf-status" role="status">
          <span>Couldn't refresh. {s.error}</span>
          <button className="btn small-btn" onClick={() => void loadSocial({ force: true })}>
            Try again
          </button>
        </div>
      )}

      <GapNote gaps={s.gaps} />

      {s.pending.length > 0 && <Requests people={s.pending} />}

      <Shelf
        title="Friends Are Listening To"
        items={listening.map((x) => x.item)}
        subtitleFor={(it) => {
          const who = whoPlayed.get(`${it.type}:${it.id}`);
          return who ? `${who} is listening` : undefined;
        }}
      />

      <section className="section" aria-label="Following">
        <div className="section-head">
          <h2>Following</h2>
        </div>
        {s.following.length ? (
          <ul className="friend-list">
            {s.following.map((f) => (
              <li key={f.id}>
                <FriendRow f={f} />
              </li>
            ))}
          </ul>
        ) : s.gaps.following ? (
          <p className="muted">This list isn't available right now.</p>
        ) : (
          <p className="muted">You aren't following anyone yet. Find people below, or in the Apple Music app.</p>
        )}
      </section>

      <FindPeople followingIds={new Set(s.following.map((f) => f.id))} />
    </div>
  );
}

/** A person: avatar, name, handle and a peek at what they've been playing. */
function FriendRow({ f, action }: { f: Friend; action?: React.ReactNode }) {
  return (
    <div className="friend-row">
      <button className="friend-row-main" onClick={() => navigate({ name: "friend", id: f.id })}>
        <Avatar f={f} size={44} />
        <span className="friend-row-text">
          <span className="friend-row-name">{f.name}</span>
          <span className="friend-row-sub">
            {f.listening[0]?.attributes?.name ? `Listening to ${f.listening[0].attributes.name}` : f.handle ? `@${f.handle}` : f.isPrivate ? "Private profile" : ""}
          </span>
        </span>
        {f.listening.length > 0 && (
          <span className="friend-row-peek" aria-hidden>
            {f.listening.slice(0, 3).map((it) => (
              <Artwork key={`${it.type}-${it.id}`} template={it.attributes?.artwork?.url} size={36} seed={it.attributes?.name} />
            ))}
          </span>
        )}
      </button>
      {action}
    </div>
  );
}

function Requests({ people }: { people: Friend[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (f: Friend, accept: boolean) => {
    setBusy(f.id);
    try {
      await answerRequest(f.id, accept);
      notify(accept ? `${f.name} can now follow you` : `Declined ${f.name}`, 2500);
    } catch (err) {
      notify(`Couldn't answer the request. ${socialErrorText(err)}`, 5000);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="section" aria-label="Follow requests">
      <div className="section-head">
        <h2>Follow Requests</h2>
      </div>
      <ul className="friend-list">
        {people.map((f) => (
          <li key={f.id}>
            <FriendRow
              f={f}
              action={
                <span className="friend-actions">
                  <button className="btn btn-primary small-btn" disabled={busy === f.id} onClick={() => void answer(f, true)}>
                    Accept
                  </button>
                  <button className="btn small-btn" disabled={busy === f.id} onClick={() => void answer(f, false)}>
                    Decline
                  </button>
                </span>
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function FindPeople({ followingIds }: { followingIds: Set<string> }) {
  const [term, setTerm] = useState("");
  const [state, setState] = useState<{ results: Friend[]; searched: string; busy: boolean; error: string | null }>({ results: [], searched: "", busy: false, error: null });
  const seq = useRef(0);

  useEffect(() => {
    const q = term.trim();
    if (q.length < 2) return setState((s) => ({ ...s, results: [], searched: "", busy: false, error: null }));
    const mine = ++seq.current;
    setState((s) => ({ ...s, busy: true }));
    const t = setTimeout(() => {
      searchPeople(q)
        .then((results) => mine === seq.current && setState({ results, searched: q, busy: false, error: null }))
        .catch((err) => mine === seq.current && setState({ results: [], searched: q, busy: false, error: socialErrorText(err) }));
    }, 350);
    return () => clearTimeout(t);
  }, [term]);

  return (
    <section className="section" aria-label="Find people">
      <div className="section-head">
        <h2>Find People</h2>
      </div>
      <label className="search friends-search">
        <Search size={15} />
        <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Name or @handle" aria-label="Find people by name or handle" />
      </label>
      {state.error ? (
        <p className="muted">Couldn't search. {state.error}</p>
      ) : state.busy ? (
        <p className="muted">Searching…</p>
      ) : state.searched && !state.results.length ? (
        <p className="muted">No profiles found for “{state.searched}”.</p>
      ) : (
        <ul className="friend-list">
          {state.results.map((f) => (
            <li key={f.id}>
              <FriendRow f={f} action={f.followState === "self" ? undefined : <FollowButton f={f} following={followingIds.has(f.id)} />} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Follow / Following / Requested. Clicking Following or Requested undoes it. */
function FollowButton({ f, following }: { f: Friend; following?: boolean }) {
  const initial = following ? "following" : f.followState === "following" || f.followState === "requested" ? f.followState : "notFollowing";
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => setState(initial), [initial]);
  if (f.followState === "blocked" || f.followState === "blockedBy" || f.followState === "self") return null;

  const click = async () => {
    setBusy(true);
    try {
      if (state === "notFollowing") {
        const next = await follow(f.id, f.isPrivate);
        setState(next);
        notify(next === "requested" ? `Asked to follow ${f.name}` : `Following ${f.name}`, 2500);
      } else {
        await unfollow(f.id);
        setState("notFollowing");
        notify(state === "requested" ? `Cancelled the request to ${f.name}` : `Unfollowed ${f.name}`, 2500);
      }
    } catch (err) {
      notify(`Couldn't update. ${socialErrorText(err)}`, 5000);
    } finally {
      setBusy(false);
    }
  };
  const label = state === "following" ? "Following" : state === "requested" ? "Requested" : "Follow";
  return (
    <button
      className={`btn small-btn ${state === "notFollowing" ? "btn-primary" : ""}`}
      disabled={busy}
      onClick={() => void click()}
      title={state === "following" ? `Unfollow ${f.name}` : state === "requested" ? "Cancel the request" : undefined}
    >
      {label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// One person's profile
// ---------------------------------------------------------------------------

export function FriendView({ id }: { id: string }) {
  const [state, setState] = useState<{ f: Friend | null; status: "loading" | "ready" | "missing" | "error"; error?: string }>({ f: null, status: "loading" });
  const [nonce, setNonce] = useState(0);
  const followingIds = useStore(socialStore).following.map((x) => x.id);

  useEffect(() => {
    let alive = true;
    // Show what we already know about a friend right away.
    const known = socialStore.get().following.find((x) => x.id === id) ?? (socialStore.get().me?.id === id ? socialStore.get().me : null);
    setState({ f: known ?? null, status: known ? "ready" : "loading" });
    loadProfile(id)
      .then((f) => alive && setState(f ? { f: f.limited && known ? { ...known, limited: true } : f, status: "ready" } : { f: null, status: "missing" }))
      .catch((err) => alive && setState((s) => (s.f ? s : { f: null, status: "error", error: socialErrorText(err) })));
    return () => {
      alive = false;
    };
  }, [id, nonce]);

  useEffect(() => setRouteTitle({ name: "friend", id }, state.f?.name), [id, state.f?.name]);

  if (state.status === "loading") return <Loading label="Loading profile…" />;
  if (!state.f) {
    return (
      <div className="page pad">
        <div className="friends-note" role="alert">
          <h2>{state.status === "missing" ? "This profile isn't available" : "Couldn't load this profile"}</h2>
          <p>{state.status === "missing" ? "It may have been made private or removed." : state.error}</p>
          {state.status === "error" && (
            <button className="btn" onClick={() => setNonce((n) => n + 1)}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const f = state.f;
  const self = f.followState === "self";
  const hidden = f.isPrivate && !self && f.followState !== "following" && !followingIds.includes(f.id);
  return (
    <div className="page pad friend-page">
      <header className="friend-hero">
        <Avatar f={f} size={140} />
        <div className="friend-hero-text">
          <h1 className="friend-hero-name">{f.name}</h1>
          <p className="friend-hero-meta">
            {[f.handle ? `@${f.handle}` : null, f.following !== undefined ? plural(f.following, "following", "following") : null, f.followers !== undefined ? plural(f.followers, "follower") : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {!self && (
            <div className="hero-actions">
              <FollowButton f={f} following={followingIds.includes(f.id)} />
            </div>
          )}
        </div>
      </header>
      {hidden ? (
        <div className="friends-note">
          <h2>This profile is private</h2>
          <p>Follow {f.name} to see what they're listening to. They'll need to accept your request.</p>
        </div>
      ) : (
        <>
          <Shelf title="Listening To" items={f.listening} />
          <Shelf title="Shared Playlists" items={f.sharedPlaylists} />
          {!f.listening.length && !f.sharedPlaylists.length && (
            <p className="muted">{f.limited ? "Apple only shows what this profile plays and shares in its own apps." : "Nothing shared on this profile yet."}</p>
          )}
        </>
      )}
    </div>
  );
}
