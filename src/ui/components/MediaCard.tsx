import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Resource } from "../musickit/types";
import { addToLibrary } from "../musickit/catalog";
import { isLibraryId } from "../musickit/library";
import { getCollectionTracksCached } from "../state/collections";
import { notify, playStation as playStationById, playTracks, playerStore, shufflePlay, sourceStore, togglePlay } from "../state/player";
import { useStoreSelector } from "../state/store";
import { isPinned, togglePin } from "../state/pins";
import { navigate, openTab, routeFor, wantsNewTab } from "../state/router";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { openTrackMenu } from "./trackMenu";
import { ChevronLeft, ChevronRight, Explicit, Pause, Play } from "./icons";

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
  // The collection the queue was started from: its card shows it's playing.
  const current = useStoreSelector(sourceStore, (s) => !!s.id && s.id === item.id);
  const playing = useStoreSelector(playerStore, (s) => current && s.isPlaying);
  const sub = subtitle ?? subtitleOf(item);

  const open = (e?: React.MouseEvent) => {
    if (route) navigate(route, { newTab: !!e && wantsNewTab(e) });
    else if (isSong(item)) void playTracks([item]);
    else if (item.type === "stations") void playStation(item);
  };

  // Open and Play are siblings (a button inside a button reads badly to
  // screen readers and can't both take focus); CSS puts Play over the art.
  return (
    <div
      className={`card ${current ? "is-current" : ""}`}
      onContextMenu={(e) => openItemMenu(e, item)}
      onAuxClick={(e) => e.button === 1 && route && openTab(route)}
    >
      <button
        type="button"
        className="card-hit"
        data-card
        onClick={open}
        aria-label={[a.name, sub].filter(Boolean).join(", ")}
        onKeyDown={(e) => {
          // Menu key / Shift+F10: the right-click menu, at the card.
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            const r = e.currentTarget.getBoundingClientRect();
            e.preventDefault();
            openItemMenu(new MouseEvent("contextmenu", { clientX: r.left + 24, clientY: r.top + 24 }), item);
          }
        }}
      >
        <span className="card-art">
          <Artwork template={a.artwork?.url} size={180} seed={a.name} round={isArtist} />
        </span>
        <span className="card-title">
          <Marquee>{a.name}</Marquee>
          {a.contentRating === "explicit" && <Explicit />}
        </span>
        <span className="card-sub">
          <Marquee>{sub}</Marquee>
        </span>
      </button>
      {!isArtist && (
        <button
          type="button"
          className="card-play"
          tabIndex={-1}
          aria-label={playing ? `Pause ${a.name}` : `Play ${a.name}`}
          onClick={() => (current ? void togglePlay() : void playContainer(item))}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
      )}
    </div>
  );
}

/**
 * Arrow keys move between the cards of a row or grid, so Tab doesn't have to
 * walk every card. Up/Down pick the nearest card in the row above or below.
 */
export function cardArrowKeys(e: KeyboardEvent<HTMLElement>): void {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  const target = e.target as HTMLElement;
  if (!target.matches?.("[data-card]")) return;
  const cards = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-card]")];
  const i = cards.indexOf(target);
  if (i < 0) return;
  let next = -1;
  if (e.key === "ArrowLeft") next = i - 1;
  else if (e.key === "ArrowRight") next = i + 1;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = cards.length - 1;
  else {
    const here = target.getBoundingClientRect();
    const down = e.key === "ArrowDown";
    let best = Infinity;
    cards.forEach((c, k) => {
      const r = c.getBoundingClientRect();
      if (down ? r.top <= here.top + 4 : r.top >= here.top - 4) return;
      const d = Math.abs(r.top - here.top) * 4 + Math.abs(r.left - here.left);
      if (d < best) {
        best = d;
        next = k;
      }
    });
  }
  if (next < 0 || next >= cards.length) return;
  e.preventDefault();
  cards[next].focus({ preventScroll: true });
  cards[next].scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
}

export function CardGrid({ items }: { items: Resource[] }) {
  return (
    <div className="grid" onKeyDown={cardArrowKeys}>
      {items.map((it) => (
        <MediaCard key={`${it.type}-${it.id}`} item={it} />
      ))}
    </div>
  );
}

/** Horizontal, scrollable row of cards (Home, artist pages, search). */
export function Shelf({
  title,
  items,
  onSeeAll,
  action,
  children,
  subtitleFor,
}: {
  title: string;
  items: Resource[];
  /** Card subtitle per item (e.g. which friend is playing it). */
  subtitleFor?: (item: Resource) => string | undefined;
  onSeeAll?: () => void;
  /** Extra control in the heading row (e.g. "Feeling lucky"). */
  action?: ReactNode;
  /** Shown instead of the row (first load, error). */
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: "smooth" });
  // Arrows only when the row actually overflows, each disabled at its end.
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [items.length]);
  if (!items.length && !children) return null;
  return (
    <section className="shelf" aria-label={title}>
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
          {action}
          {(edges.left || edges.right) && (
            <>
              <button className="icon-btn round" onClick={() => scroll(-1)} disabled={!edges.left} aria-label={`Scroll ${title} left`}>
                <ChevronLeft size={16} />
              </button>
              <button className="icon-btn round" onClick={() => scroll(1)} disabled={!edges.right} aria-label={`Scroll ${title} right`}>
                <ChevronRight size={16} />
              </button>
            </>
          )}
        </div>
      </div>
      {children}
      {items.length > 0 && (
        <div className="shelf-row" ref={ref} onKeyDown={cardArrowKeys}>
          {items.map((it) => (
            <MediaCard key={`${it.type}-${it.id}`} item={it} subtitle={subtitleFor?.(it)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Placeholder row while a shelf loads for the first time. */
export function ShelfSkeleton({ count = 7 }: { count?: number }) {
  return (
    <div className="shelf-row skeleton-row" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton-card">
          <span className="skel-art" />
          <span className="skel-line" />
          <span className="skel-line short" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

export function openItemMenu(e: React.MouseEvent | MouseEvent, item: Resource) {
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
export async function playContainer(item: Resource, shuffle = false) {
  try {
    if (item.type === "stations") return playStation(item);
    if (isSong(item)) return playTracks([item]);
    const kind = item.type.includes("playlist") ? "playlist" : "album";
    const tracks = await getCollectionTracksCached(kind, item.id);
    if (shuffle) await shufflePlay(tracks, kind, item.id);
    else await playTracks(tracks, 0, { shuffle: false, context: kind, source: item.id });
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
