/**
 * Home: a launch pad, not a browse page. The two things done first on most
 * launches (shuffle the user's own daily playlist, or pick up the last song)
 * are one press each; below them, one-row shelves of what's recent and of
 * things only Orchard has (New releases, the Listen List). Pins and playlists
 * stay in the sidebar rather than being repeated here.
 */
import { useEffect, useMemo, useState } from "react";
import type { Resource } from "../musickit/types";
import { Artwork } from "../components/Artwork";
import { Shelf, ShelfSkeleton } from "../components/MediaCard";
import { PlaylistSelect } from "../components/PlaylistSelect";
import { Pause, Play, Shuffle } from "../components/icons";
import { formatTime } from "../lib/queue";
import { getCollectionTracksCached, peekCollection, readCache, subscribeCollection } from "../state/collections";
import { homeStore, refreshHome, retrySection, setShufflePlaylist, shuffleStore, type SectionState } from "../state/home";
import { listStore } from "../state/listenlist";
import { useLocalArtFor } from "../state/local";
import { libraryStore } from "../state/membership";
import { notify, playerStore, playTracks, shufflePlay, sourceStore, timeStore, togglePlay } from "../state/player";
import { releasesStore } from "../state/releases";
import { socialStore } from "../state/social";
import { friendsListening } from "../lib/social";
import { navigate } from "../state/router";
import { useStore, useStoreSelector } from "../state/store";
import { openWheel } from "./ListenView";

export function HomeView() {
  useEffect(() => refreshHome(), []);
  const { played, added } = useStore(homeStore);
  const releases = useStoreSelector(releasesStore, (s) => s.results);
  const listItems = useStoreSelector(listStore, (s) => s.items);
  const following = useStoreSelector(socialStore, (s) => s.following);
  const friendItems = useMemo(() => friendsListening(following, 14), [following]);

  const newReleases = useMemo(() => [...releases].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate)).slice(0, 14).map(releaseResource), [releases]);
  const todo = useMemo(() => listItems.filter((x) => x.status === "todo"), [listItems]);
  const listCards = useMemo(
    () =>
      todo
        .filter((x) => x.id)
        .sort((a, b) => b.addedAt - a.addedAt)
        .slice(0, 14)
        .map((x): Resource => ({ id: x.id!, type: "artists", attributes: { name: x.name, artwork: x.artwork ? { url: x.artwork } : undefined } })),
    [todo]
  );

  const nothing = played.loaded && added.loaded && !played.items.length && !added.items.length && !newReleases.length && !listCards.length && !played.error && !added.error;

  return (
    <div className="page pad home">
      <h1 className="sr-only">Home</h1>
      <LaunchPad />

      <LoadedShelf title="Recently Played" state={played} onRetry={() => retrySection("played")} />
      <Shelf
        title="Friends Are Listening To"
        items={friendItems.map((x) => x.item)}
        onSeeAll={() => navigate({ name: "friends" })}
        subtitleFor={(it) => {
          const who = friendItems.find((x) => x.item.id === it.id && x.item.type === it.type)?.friend.name;
          return who ? `${who} is listening` : undefined;
        }}
      />
      <Shelf title="New Releases" items={newReleases} onSeeAll={() => navigate({ name: "new" })} />
      <Shelf
        title="From Your Listen List"
        items={listCards}
        onSeeAll={() => navigate({ name: "listen" })}
        action={
          todo.length > 0 && (
            <button className="btn small-btn" onClick={() => openWheel(todo)}>
              Feeling lucky
            </button>
          )
        }
      />
      <LoadedShelf title="Recently Added" state={added} onRetry={() => retrySection("added")} onSeeAll={() => navigate({ name: "albums" })} />

      {nothing && (
        <div className="home-empty">
          <h2>Nothing here yet</h2>
          <p>Play something or add music to your library, and your recent listening shows up here.</p>
          <button className="btn" onClick={() => navigate({ name: "playlists" })}>
            Open your playlists
          </button>
        </div>
      )}
    </div>
  );
}

/** A shelf fed by the Home loader: skeleton on first load, inline error with Retry. */
function LoadedShelf({ title, state, onRetry, onSeeAll }: { title: string; state: SectionState; onRetry: () => void; onSeeAll?: () => void }) {
  const status = !state.loaded ? (
    <ShelfSkeleton />
  ) : state.error ? (
    <div className="shelf-status" role="status">
      <span>{state.items.length ? `Couldn't refresh ${title}. ${state.error}` : `Couldn't load ${title}. ${state.error}`}</span>
      <button className="btn small-btn" onClick={onRetry} disabled={state.refreshing}>
        {state.refreshing ? "Trying…" : "Try again"}
      </button>
    </div>
  ) : null;
  return (
    <Shelf title={title} items={state.items} onSeeAll={state.items.length ? onSeeAll : undefined}>
      {status}
    </Shelf>
  );
}

// ---------------------------------------------------------------------------
// Launch pad: Shuffle <your playlist> and Continue <last song>
// ---------------------------------------------------------------------------

function LaunchPad() {
  const hasSong = useStoreSelector(playerStore, (s) => !!s.nowPlaying);
  return (
    <section className={`launch ${hasSong ? "" : "single"}`} aria-label="Start listening">
      <ShuffleTile />
      {hasSong && <ContinueTile />}
    </section>
  );
}

function usePlaylistCount(id: string | undefined): number | undefined {
  const [count, setCount] = useState<number | undefined>(() => (id ? peekCollection("playlist", id)?.tracks.length : undefined));
  useEffect(() => {
    if (!id) return setCount(undefined);
    let alive = true;
    void readCache("playlist", id).then((c) => alive && c && setCount(c.tracks.length));
    const off = subscribeCollection("playlist", id, (c) => setCount(c.tracks.length));
    return () => {
      alive = false;
      off();
    };
  }, [id]);
  return count;
}

function ShuffleTile() {
  const pick = useStoreSelector(shuffleStore, (s) => s.pick);
  const playlists = useStoreSelector(libraryStore, (s) => s.playlists);
  const loaded = useStoreSelector(libraryStore, (s) => s.loaded);
  const playing = useStoreSelector(sourceStore, (s) => !!pick && s.id === pick.id);
  const meta = pick ? playlists.find((p) => p.id === pick.id) : undefined;
  const name = meta?.attributes?.name ?? pick?.name;
  const count = usePlaylistCount(pick?.id);
  const [busy, setBusy] = useState<"shuffle" | "play" | null>(null);

  const start = async (shuffle: boolean) => {
    if (!pick || busy) return;
    setBusy(shuffle ? "shuffle" : "play");
    try {
      const tracks = await getCollectionTracksCached("playlist", pick.id);
      if (!tracks.length) return notify(`“${name}” has no songs to play.`);
      if (shuffle) await shufflePlay(tracks, "playlist", pick.id);
      else await playTracks(tracks, 0, { shuffle: false, context: "playlist", source: pick.id });
    } catch (err) {
      console.error(err);
      notify(`Couldn't load “${name}”. Check your connection and try again.`);
    } finally {
      setBusy(null);
    }
  };

  if (!pick) {
    return (
      <div className="launch-tile launch-shuffle is-empty">
        <div className="launch-body">
          <h2 className="launch-title">Your shuffle playlist</h2>
          <p className="launch-meta">Pick the playlist you shuffle most. It gets a one-press Shuffle right here.</p>
          <div className="launch-actions">
            <PlaylistSelect playlists={playlists} value={null} onChange={setShufflePlaylist} disabled={!loaded} placeholder={loaded ? "Choose a playlist" : "Loading your playlists…"} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`launch-tile launch-shuffle ${playing ? "is-current" : ""}`}>
      <button className="launch-art" onClick={() => navigate({ name: "playlist", id: pick.id })} aria-label={`Open ${name}`}>
        <Artwork template={meta?.attributes?.artwork?.url} size={300} seed={name} />
      </button>
      <div className="launch-body">
        <h2 className="launch-title">
          <button className="launch-title-btn" onClick={() => navigate({ name: "playlist", id: pick.id })}>
            {name}
          </button>
        </h2>
        <p className="launch-meta">
          {count !== undefined ? `${count.toLocaleString()} ${count === 1 ? "song" : "songs"}` : "Playlist"}
          {" · "}
          <PlaylistSelect playlists={playlists} value={pick.id} onChange={setShufflePlaylist} variant="link" label="Change playlist" />
        </p>
        <div className="launch-actions">
          <button className="btn btn-primary" onClick={() => void start(true)} disabled={!!busy}>
            <Shuffle size={16} /> {busy === "shuffle" ? "Loading…" : "Shuffle"}
          </button>
          <button className="btn" onClick={() => void start(false)} disabled={!!busy}>
            <Play size={14} /> {busy === "play" ? "Loading…" : "Play in order"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ContinueTile() {
  const np = useStoreSelector(playerStore, (s) => s.nowPlaying);
  const isPlaying = useStoreSelector(playerStore, (s) => s.isPlaying);
  const { time, duration } = useStore(timeStore);
  // Imported/uploaded songs often have no Apple artwork: use the matching local file's cover, like the player bar.
  const localArt = useLocalArtFor(np?.title, np?.artist, 240);
  if (!np) return null;
  const pct = duration > 0 ? Math.min(100, (time / duration) * 100) : 0;
  const goAlbum = np.albumId ? () => navigate({ name: "album", id: np.albumId! }) : undefined;
  return (
    <div className="launch-tile launch-continue">
      <button className="launch-art small" onClick={goAlbum} disabled={!goAlbum} aria-label={goAlbum ? `Open ${np.album}` : np.title}>
        <Artwork template={np.artwork} size={240} seed={np.title} fallbackSrc={localArt} steady />
      </button>
      <div className="launch-body">
        <h2 className="launch-song">{np.title}</h2>
        <p className="launch-meta">{[np.artist, np.album].filter(Boolean).join(" · ")}</p>
        <div className="launch-progress" aria-hidden>
          <div className="launch-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <div className="launch-actions">
          <button className="btn" onClick={() => void togglePlay()}>
            {isPlaying ? <Pause size={14} /> : <Play size={14} />} {isPlaying ? "Pause" : "Resume"}
          </button>
          <span className="launch-time">
            {formatTime(time)} of {formatTime(duration)}
          </span>
        </div>
      </div>
    </div>
  );
}

function releaseResource(r: { id: string; name: string; artistName: string; artwork?: string; releaseDate: string; isSingle?: boolean; isSong?: boolean }): Resource {
  return { id: r.id, type: r.isSong ? "songs" : "albums", attributes: { ...(r.isSong ? { playParams: { id: r.id, kind: "song" } } : {}), name: r.name, artistName: r.artistName, artwork: r.artwork ? { url: r.artwork } : undefined, releaseDate: r.releaseDate, isSingle: r.isSingle } };
}
