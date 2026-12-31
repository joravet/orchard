/**
 * Artist pages for any artist on Apple Music (Cider-style): hero, latest
 * release, top songs, albums, singles & EPs, appears on, playlists, similar
 * artists, about. Library artists jump to their catalog page when matched.
 */
import { useEffect, useState } from "react";
import { VIEW_TITLES, catalogArtistFor, getArtistView, getCatalogArtist } from "../musickit/catalog";
import { isLibraryId } from "../musickit/library";
import { fetchAll } from "../musickit/bridge";
import type { Resource } from "../musickit/types";
import { lightHtml } from "../lib/lightHtml";
import { artworkUrlSized, formatTime } from "../lib/queue";
import { useAsync } from "../lib/hooks";
import { playTracks, shufflePlay } from "../state/player";
import { navigate, setRouteTitle } from "../state/router";
import { Marquee } from "../components/Marquee";
import { Artwork } from "../components/Artwork";
import { CardGrid, MediaCard, Shelf } from "../components/MediaCard";
import { TrackList } from "../components/TrackList";
import { openTrackMenu } from "../components/trackMenu";
import { CheckCircle, Explicit, Play, PlusCircle, Shuffle } from "../components/icons";
import { ErrorState, Loading, PageTitle } from "./common";
import { addFromArtist, listStore } from "../state/listenlist";
import { artistKey } from "../lib/artists";
import { useStore } from "../state/store";

export function ArtistView({ id }: { id: string }) {
  if (isLibraryId(id)) return <LibraryArtist id={id} />;
  return <CatalogArtist id={id} />;
}

// --- Library artist: redirect to the catalog page when possible -----------------------

function LibraryArtist({ id }: { id: string }) {
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    let alive = true;
    void catalogArtistFor(id).then((catalogId) => {
      if (!alive) return;
      if (catalogId) navigate({ name: "artist", id: catalogId }, { replace: true });
      else setFallback(true);
    });
    return () => {
      alive = false;
    };
  }, [id]);
  const albums = useAsync(() => (fallback ? fetchAll(`/v1/me/library/artists/${id}/albums`) : Promise.resolve([])), [fallback, id]);
  if (!fallback) return <Loading />;
  return (
    <div className="page pad">
      <PageTitle>Albums in your library</PageTitle>
      <CardGrid items={albums.data ?? []} />
    </div>
  );
}

// --- Catalog artist ---------------------------------------------------------------------

const SHELVES = ["full-albums", "singles", "live-albums", "compilation-albums", "appears-on-albums", "featured-playlists", "similar-artists"];

function CatalogArtist({ id }: { id: string }) {
  const { data, error, reload } = useAsync(() => getCatalogArtist(id), [id]);
  useEffect(() => setRouteTitle({ name: "artist", id }, data?.meta.attributes?.name), [id, data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Loading />;

  const a = data.meta.attributes ?? {};
  const topSongs = data.views["top-songs"] ?? [];
  const latest = data.views["latest-release"]?.[0];
  const ed = a.editorialArtwork ?? {};
  const banner = ed.bannerUberImage ?? ed.centeredFullscreenBackground ?? ed.storeFlowcase ?? ed.subscriptionHero;
  const bannerUrl = banner?.url ? artworkUrlSized(banner.url, 2400, 1000, "sr") : undefined;
  const seeAll = (view: string) => navigate({ name: "artistView", id, view, title: `${a.name} — ${VIEW_TITLES[view] ?? view}` });

  return (
    <div className="page artist-page">
      <header className={`artist-hero ${bannerUrl ? "has-banner" : ""}`}>
        {bannerUrl ? (
          <img className="artist-banner" src={bannerUrl} alt="" draggable={false} />
        ) : (
          <div className="artist-banner blurred" style={{ backgroundImage: a.artwork?.url ? `url(${artworkUrlSized(a.artwork.url, 600, 600)})` : undefined }} />
        )}
        <div className="artist-hero-inner">
          {!bannerUrl && <Artwork template={a.artwork?.url} size={168} seed={a.name} round className="artist-avatar" />}
          <h1 className="artist-name">{a.name}</h1>
          <div className="hero-actions">
            <button className="btn btn-primary" disabled={!topSongs.length} onClick={() => void playTracks(topSongs, 0, { shuffle: false, context: "artist" })}>
              <Play size={15} /> Play
            </button>
            <button className="btn btn-glass" disabled={!topSongs.length} onClick={() => void shufflePlay(topSongs, "artist")}>
              <Shuffle size={15} /> Shuffle
            </button>
            <ListButton id={id} name={a.name ?? ""} artwork={a.artwork?.url} genre={a.genreNames?.[0]} />
          </div>
        </div>
      </header>

      <div className="pad-x">
        {(latest || topSongs.length > 0) && (
          <div className="artist-top">
            {latest && (
              <div className="latest">
                <div className="eyebrow">Latest Release</div>
                <MediaCard item={latest} subtitle={latest.attributes?.releaseDate ? new Date(latest.attributes.releaseDate + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : undefined} />
              </div>
            )}
            {topSongs.length > 0 && (
              <div className="top-songs">
                <div className="shelf-head">
                  <h2>
                    <button className="shelf-title-btn" onClick={() => seeAll("top-songs")}>
                      Top Songs ›
                    </button>
                  </h2>
                </div>
                <div className="top-songs-grid">
                  {topSongs.slice(0, 10).map((t, i) => (
                    <TopSong key={t.id} track={t} onPlay={() => void playTracks(topSongs, i, { context: "artist" })} />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {SHELVES.map((view) =>
          data.views[view]?.length ? (
            <Shelf key={view} title={VIEW_TITLES[view] ?? view} items={data.views[view]} onSeeAll={data.more.has(view) || data.views[view].length > 8 ? () => seeAll(view) : undefined} />
          ) : null
        )}

        {(a.artistBio || a.origin || a.bornOrFormed || a.genreNames?.length) && (
          <section className="about">
            <h2>About {a.name}</h2>
            {a.artistBio && <p className="about-bio" dangerouslySetInnerHTML={{ __html: lightHtml(a.artistBio) }} />}
            <dl className="about-facts">
              {a.origin && (
                <div>
                  <dt>Hometown</dt>
                  <dd>{a.origin}</dd>
                </div>
              )}
              {a.bornOrFormed && (
                <div>
                  <dt>Born / Formed</dt>
                  <dd>{a.bornOrFormed}</dd>
                </div>
              )}
              {a.genreNames?.length ? (
                <div>
                  <dt>Genre</dt>
                  <dd>{a.genreNames.join(", ")}</dd>
                </div>
              ) : null}
            </dl>
          </section>
        )}
      </div>
    </div>
  );
}

function TopSong({ track, onPlay }: { track: Resource; onPlay: () => void }) {
  const a = track.attributes ?? {};
  const year = a.releaseDate?.slice(0, 4);
  return (
    <div className="top-song" onDoubleClick={onPlay} onContextMenu={(e) => openTrackMenu(e, track, { play: onPlay })}>
      <button className="top-song-art" onClick={onPlay} aria-label={`Play ${a.name}`}>
        <Artwork template={a.artwork?.url} size={48} seed={a.name} />
        <span className="top-song-play">
          <Play size={14} />
        </span>
      </button>
      <span className="title-text">
        <span className="t-name">
          <Marquee>{a.name}</Marquee>
          {a.contentRating === "explicit" && <Explicit />}
        </span>
        <span className="t-sub">
          <Marquee>{[a.albumName, year].filter(Boolean).join(" · ")}</Marquee>
        </span>
      </span>
      <span className="top-song-time">{a.durationInMillis ? formatTime(a.durationInMillis / 1000) : ""}</span>
    </div>
  );
}

// --- "See All" ------------------------------------------------------------------------------

export function ArtistViewPage({ id, view, title }: { id: string; view: string; title: string }) {
  const { data, error, reload } = useAsync(() => getArtistView(id, view), [id, view]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const songs = view.includes("songs");
  return (
    <div className="page">
      <div className="pad-x">
        <PageTitle
          actions={
            songs && data.length ? (
              <>
                <button className="btn btn-primary" onClick={() => void playTracks(data, 0, { shuffle: false })}>
                  <Play size={15} /> Play
                </button>
                <button className="btn" onClick={() => void shufflePlay(data)}>
                  <Shuffle size={15} /> Shuffle
                </button>
              </>
            ) : undefined
          }
        >
          {title}
        </PageTitle>
      </div>
      {songs ? (
        <TrackList tracks={data} />
      ) : (
        <div className="pad-x">
          <CardGrid items={data} />
        </div>
      )}
    </div>
  );
}

/** "+ Listen List" / "✓ On Listen List" on artist pages. */
function ListButton({ id, name, artwork, genre }: { id: string; name: string; artwork?: string; genre?: string }) {
  const { items } = useStore(listStore);
  const key = artistKey(name);
  const item = items.find((x) => x.key === key);
  if (!name) return null;
  if (item)
    return (
      <button className="btn btn-glass" onClick={() => navigate({ name: "listen" })} title="Open your Listen List">
        <CheckCircle size={15} /> {item.status === "done" ? "Listened" : "On Listen List"}
      </button>
    );
  return (
    <button className="btn btn-glass" onClick={() => addFromArtist(id, name, artwork, genre)} title="Save this artist to check out later (doesn't touch your library)">
      <PlusCircle size={15} /> Listen List
    </button>
  );
}
