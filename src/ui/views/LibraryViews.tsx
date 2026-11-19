import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  allLibrarySongs,
  libraryAlbumsPage,
  libraryArtistsPage,
  libraryPlaylists,
  librarySongsPage,
} from "../musickit/library";
import type { Resource } from "../musickit/types";
import { ScrollContext, useAsync, usePaged } from "../lib/hooks";
import { notify, playTracks, shufflePlay } from "../state/player";
import { navigate } from "../state/router";
import { Marquee } from "../components/Marquee";
import { Artwork } from "../components/Artwork";
import { CardGrid } from "../components/MediaCard";
import { TrackList } from "../components/TrackList";
import { Play, Shuffle } from "../components/icons";
import { ErrorState, Loading, PageTitle } from "./common";

// --- Songs -----------------------------------------------------------------------

export function LibrarySongsView() {
  const { items, hasMore, total, error, loadMore } = usePaged(librarySongsPage);
  const [loadingAll, setLoadingAll] = useState<number | null>(null);

  // Playing from a partially-loaded list would cut the queue short, so load
  // the whole library first (shows progress for big libraries).
  const withAll = useCallback(
    async (fn: (all: Resource[]) => Promise<void>) => {
      if (!hasMore) return fn(items);
      setLoadingAll(0);
      try {
        const all = await allLibrarySongs((soFar) => setLoadingAll(soFar.length));
        await fn(all);
      } catch (err) {
        console.error(err);
        notify("Couldn't load your full library.");
      } finally {
        setLoadingAll(null);
      }
    },
    [hasMore, items]
  );

  if (error && !items.length) return <ErrorState error={error} />;
  if (!items.length && hasMore) return <Loading />;

  return (
    <div className="page">
      <div className="pad-x">
        <PageTitle
          actions={
            <>
              <button className="btn btn-primary" disabled={loadingAll !== null} onClick={() => void withAll((all) => playTracks(all, 0, { shuffle: false, context: "library" }))}>
                <Play size={15} /> Play
              </button>
              <button className="btn" disabled={loadingAll !== null} onClick={() => void withAll((all) => shufflePlay(all, "library"))}>
                <Shuffle size={15} /> Shuffle
              </button>
            </>
          }
        >
          Songs <span className="count">{total ?? items.length}</span>
        </PageTitle>
        {loadingAll !== null && <div className="muted small">Loading library… {loadingAll}</div>}
      </div>
      <TrackList
        tracks={items}
        onEndReached={hasMore ? loadMore : undefined}
        onPlay={(index) => {
          const chosen = items[index];
          void withAll((all) => playTracks(all, Math.max(0, all.findIndex((t) => t.id === chosen.id)), { context: "library" }));
        }}
      />
    </div>
  );
}

// --- Albums ---------------------------------------------------------------------------

export function LibraryAlbumsView() {
  const { items, hasMore, total, error, loadMore } = usePaged(libraryAlbumsPage);
  if (error && !items.length) return <ErrorState error={error} />;
  if (!items.length && hasMore) return <Loading />;
  return (
    <div className="page pad">
      <PageTitle>
        Albums <span className="count">{total ?? items.length}</span>
      </PageTitle>
      <CardGrid items={items} />
      {hasMore && <LoadMoreSentinel onVisible={loadMore} />}
    </div>
  );
}

// --- Artists ---------------------------------------------------------------------------

export function LibraryArtistsView() {
  const { items, hasMore, error, loadMore } = usePaged(libraryArtistsPage);
  if (error && !items.length) return <ErrorState error={error} />;
  if (!items.length && hasMore) return <Loading />;
  return (
    <div className="page pad">
      <PageTitle>Artists</PageTitle>
      <div className="artist-list">
        {items.map((artist) => (
          <button key={artist.id} className="artist-row" onClick={() => navigate({ name: "artist", id: artist.id })}>
            <Artwork template={artist.attributes?.artwork?.url} size={40} seed={artist.attributes?.name} round />
            <Marquee>{artist.attributes?.name}</Marquee>
          </button>
        ))}
      </div>
      {hasMore && <LoadMoreSentinel onVisible={loadMore} />}
    </div>
  );
}

// --- Playlists ----------------------------------------------------------------------------

export function LibraryPlaylistsView() {
  const { data, error, reload } = useAsync(libraryPlaylists, []);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="page pad">
      <PageTitle>
        Playlists <span className="count">{data.length}</span>
      </PageTitle>
      <CardGrid items={data} />
    </div>
  );
}

// --- helpers --------------------------------------------------------------------------------

function LoadMoreSentinel({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollRef = useContext(ScrollContext);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && cb.current(), {
      root: scrollRef.current,
      rootMargin: "600px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRef]);
  return (
    <div ref={ref} className="sentinel">
      <div className="spinner small" />
    </div>
  );
}
