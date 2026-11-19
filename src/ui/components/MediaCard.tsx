import { useRef } from "react";
import type { Resource } from "../musickit/types";
import { addToLibrary } from "../musickit/catalog";
import { isLibraryId } from "../musickit/library";
import { getCollectionTracksCached } from "../state/collections";
import { notify, playStation as playStationById, playTracks, shufflePlay } from "../state/player";
import { isPinned, togglePin } from "../state/pins";
import { navigate, openTab, routeFor, wantsNewTab } from "../state/router";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { openTrackMenu } from "./trackMenu";
import { ChevronLeft, ChevronRight, Explicit, Play } from "./icons";

const isSong = (r: Resource) => r.type === "songs" || r.type === "library-songs";

function subtitleOf(item: Resource): string {
  const a = item.attributes ?? {};
  if (item.type.includes("artist")) return "Artist";
  if (isSong(item)) return `Song · ${a.artistName ?? ""}`;
  if (item.type.includes("playlist")) return a.curatorName ?? "Playlist";
  if (item.type.includes("album")) {
    const year = a.releaseDate?.slice(0, 4);
    return [a.artistName, a.isSingle ? "Single" : null, year].filter(Boolean).join(" · ");
  }
  return a.artistName ?? "";
}

/** Album / playlist / artist / song / station tile. */
export function MediaCard({ item, subtitle }: { item: Resource; subtitle?: string }) {
  const a = item.attributes ?? {};
  const route = routeFor(item);
  const isArtist = item.type.includes("artist");

  const open = (e?: React.MouseEvent | React.KeyboardEvent) => {
    if (route) navigate(route, { newTab: !!e && wantsNewTab(e as React.MouseEvent) });
    else if (isSong(item)) void playTracks([item]);
    else if (item.type === "stations") void playStation(item);
  };

  return (
    <div
      className="card"
      onClick={open}
      onAuxClick={(e) => e.button === 1 && route && openTab(route)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && open()}
      onContextMenu={(e) => openItemMenu(e, item)}
    >
      <div className="card-art">
        <Artwork template={a.artwork?.url} size={180} seed={a.name} round={isArtist} />
        {!isArtist && (
          <button
            className="card-play"
            aria-label={`Play ${a.name}`}
            onClick={(e) => {
              e.stopPropagation();
              void playContainer(item);
            }}
          >
            <Play size={16} />
          </button>
        )}
      </div>
      <div className="card-title">
        <Marquee>{a.name}</Marquee>
        {a.contentRating === "explicit" && <Explicit />}
      </div>
      <div className="card-sub">
        <Marquee>{subtitle ?? subtitleOf(item)}</Marquee>
      </div>
    </div>
  );
}

export function CardGrid({ items }: { items: Resource[] }) {
  return (
    <div className="grid">
      {items.map((it) => (
        <MediaCard key={`${it.type}-${it.id}`} item={it} />
      ))}
    </div>
  );
}

/** Horizontal, scrollable row of cards (artist pages, search). */
export function Shelf({ title, items, onSeeAll }: { title: string; items: Resource[]; onSeeAll?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: "smooth" });
  if (!items.length) return null;
  return (
    <section className="shelf">
      <div className="shelf-head">
        <h2>
          {onSeeAll ? (
            <button className="shelf-title-btn" onClick={onSeeAll}>
              {title} <ChevronRight size={16} />
            </button>
          ) : (
            title
          )}
        </h2>
        <div className="shelf-nav">
          <button className="icon-btn round" onClick={() => scroll(-1)} aria-label="Scroll left">
            <ChevronLeft size={16} />
          </button>
          <button className="icon-btn round" onClick={() => scroll(1)} aria-label="Scroll right">
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      <div className="shelf-row" ref={ref}>
        {items.map((it) => (
          <MediaCard key={`${it.type}-${it.id}`} item={it} />
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function openItemMenu(e: React.MouseEvent, item: Resource) {
  if (isSong(item)) return openTrackMenu(e, item);
  const route = routeFor(item);
  const collection = item.type.includes("album") || item.type.includes("playlist");
  const catalogKind = item.type === "albums" ? "albums" : item.type === "playlists" ? "playlists" : null;
  const items: MenuItem[] = [
    ...(collection
      ? ([
          { label: "Play", action: () => void playContainer(item) },
          { label: "Shuffle", action: () => void playContainer(item, true) },
          "separator",
        ] as MenuItem[])
      : []),
    ...(route
      ? [
          { label: "Open", action: () => navigate(route) },
          { label: "Open in New Tab", action: () => openTab(route) },
        ]
      : []),
    { label: isPinned(item) ? "Unpin" : "Pin", action: () => togglePin(item) },
    ...(catalogKind && !isLibraryId(item.id)
      ? [
          {
            label: "Add to Library",
            action: () =>
              void addToLibrary(catalogKind, [item.id])
                .then(() => notify(`Added “${item.attributes?.name}” to your library`, 2500))
                .catch((err) => notify(`Couldn't add: ${err instanceof Error ? err.message : String(err)}`, 6000)),
          },
        ]
      : []),
  ];
  openContextMenu(e, items);
}

/** Quick-play from a card: load the full track list, then play it. */
async function playContainer(item: Resource, shuffle = false) {
  try {
    if (item.type === "stations") return playStation(item);
    if (isSong(item)) return playTracks([item]);
    const kind = item.type.includes("playlist") ? "playlist" : "album";
    const tracks = await getCollectionTracksCached(kind, item.id);
    if (shuffle) await shufflePlay(tracks, kind);
    else await playTracks(tracks, 0, { shuffle: false, context: kind });
  } catch (err) {
    console.error(err);
    notify("Couldn't load that item.");
  }
}

async function playStation(item: Resource) {
  try {
    await playStationById(item.id);
  } catch (err) {
    console.error(err);
    notify("Couldn't start that station.");
  }
}
