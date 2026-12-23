/**
 * Library artists: round pictures under A–Z headings, a letter rail to jump
 * with, and a filter. A big library has thousands of artists, so a letter's
 * cards are only drawn when it's near the screen. Every row has a known
 * height, which keeps the scrollbar and the jumps exact.
 */
import { memo, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Resource } from "../musickit/types";
import { artistKey, groupByLetter } from "../lib/artists";
import { ScrollContext } from "../lib/hooks";
import { artistsStore, loadArtists } from "../state/artists";
import { navigate, openTab, wantsNewTab, type Route } from "../state/router";
import { useStore } from "../state/store";
import { Artwork } from "../components/Artwork";
import { cardArrowKeys, openItemMenu } from "../components/MediaCard";
import { Search } from "../components/icons";
import { ErrorState, Loading, PageTitle } from "./common";

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#"];
const MIN_CARD = 118;
const GAP = 18; // (matches .artists-grid column-gap)
const LABEL = 46; // name + space below a card
const HEAD = 44; // .artists-letter
const TOPBAR = 52; // floats over the page

type Grid = { cols: number; rowHeight: number };

export function LibraryArtistsView() {
  const { items, loaded, refreshing, error } = useStore(artistsStore);
  const [query, setQuery] = useState("");
  const q = useDeferredValue(artistKey(query) || query.trim().toLowerCase());
  const scrollRef = useContext(ScrollContext);
  const groupsRef = useRef<HTMLDivElement>(null);
  const [grid, setGrid] = useState<Grid | null>(null);
  useEffect(() => void loadArtists(), []);

  const groups = useMemo(() => {
    const match = (a: Resource) => {
      const name = a.attributes?.name ?? "";
      return artistKey(name).includes(q) || name.toLowerCase().includes(q);
    };
    return groupByLetter(q ? items.filter(match) : items);
  }, [items, q]);
  const have = useMemo(() => new Set(groups.map((g) => g.letter)), [groups]);

  const empty = !items.length;
  useLayoutEffect(() => {
    const el = groupsRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const cols = Math.max(2, Math.floor((w + GAP) / (MIN_CARD + GAP)));
      const rowHeight = Math.round((w - GAP * (cols - 1)) / cols + LABEL);
      setGrid((g) => (g?.cols === cols && g.rowHeight === rowHeight ? g : { cols, rowHeight }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [empty]);

  if (empty && error) return <ErrorState error={error} onRetry={() => void loadArtists(true)} />;
  if (empty && !loaded) return <Loading />;

  const jump = (letter: string) => {
    const sc = scrollRef.current;
    const el = groupsRef.current?.querySelector<HTMLElement>(`[data-letter="${letter}"]`);
    if (sc && el) sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - TOPBAR;
  };

  return (
    <div className="page pad">
      <PageTitle
        actions={
          <label className="find">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter artists" aria-label="Filter artists" spellCheck={false} />
          </label>
        }
      >
        Artists <span className="count">{items.length}</span>
      </PageTitle>
      {!!error && !refreshing && (
        <p className="muted small artists-note">
          Couldn't refresh your artists, so this list may be out of date or incomplete.{" "}
          <button className="link accent" onClick={() => void loadArtists(true)}>
            Try again
          </button>
        </p>
      )}
      {empty ? (
        <div className="empty">No artists in your library yet.</div>
      ) : (
        <div className="artists-body">
          <div className="artists-groups" ref={groupsRef} onKeyDown={cardArrowKeys}>
            {grid && groups.map((g) => <LetterGroup key={g.letter} letter={g.letter} items={g.items} grid={grid} />)}
            {!groups.length && <div className="empty">No artists matching “{query.trim()}”.</div>}
          </div>
          {!q && (
            <nav className="artists-rail" aria-label="Jump to letter">
              {LETTERS.map((l) => (
                <button key={l} disabled={!have.has(l)} onClick={() => jump(l)} aria-label={l === "#" ? "Numbers and other scripts" : l}>
                  {l}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}
    </div>
  );
}

const LetterGroup = memo(function LetterGroup({ letter, items, grid }: { letter: string; items: Resource[]; grid: Grid }) {
  const ref = useRef<HTMLElement>(null);
  const scrollRef = useContext(ScrollContext);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), { root: scrollRef.current, rootMargin: "900px" });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, [scrollRef]);
  const rows = Math.ceil(items.length / grid.cols);
  return (
    <section ref={ref} data-letter={letter} aria-label={letter} style={{ height: HEAD + rows * grid.rowHeight }}>
      <h2 className="artists-letter">{letter}</h2>
      {near && (
        <div className="artists-grid" style={{ gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`, gridAutoRows: grid.rowHeight }}>
          {items.map((a) => (
            <ArtistCard key={a.id} artist={a} />
          ))}
        </div>
      )}
    </section>
  );
});

const ArtistCard = memo(function ArtistCard({ artist }: { artist: Resource }) {
  const name = artist.attributes?.name ?? "";
  const route: Route = { name: "artist", id: artist.id };
  return (
    <button
      className="artist-card"
      data-card
      title={name}
      onClick={(e) => navigate(route, { newTab: wantsNewTab(e) })}
      onAuxClick={(e) => e.button === 1 && openTab(route)}
      onContextMenu={(e) => openItemMenu(e, artist)}
    >
      <Artwork template={artist.attributes?.artwork?.url} size={150} seed={name} round />
      <span className="artist-card-name">{name}</span>
    </button>
  );
});
