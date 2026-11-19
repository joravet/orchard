import { useEffect, useRef, useState } from "react";
import { suggestions } from "../musickit/catalog";
import type { Resource } from "../musickit/types";
import { playTracks } from "../state/player";
import {
  back,
  closeTab,
  currentRoute,
  moveTab,
  forward,
  navigate,
  openTab,
  routeFor,
  routeLabel,
  routerStore,
  switchTab,
  titleStore,
} from "../state/router";
import { useStore } from "../state/store";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { openTrackMenu } from "./trackMenu";
import { ChevronLeft, ChevronRight, Close, Explicit, LyricsIcon, More, Plus, QueueIcon, Search, SidebarIcon } from "./icons";
import { toggleLyrics, toggleSidebar, uiStore } from "../state/ui";

export const focusSearchEvent = "orchard:focus-search";

const label = (r: Resource): string => {
  const a = r.attributes ?? {};
  if (r.type.includes("artist")) return "Artist";
  if (r.type.includes("song")) return ["Song", a.artistName, a.albumName].filter(Boolean).join(" · ");
  if (r.type.includes("album")) return ["Album", a.artistName].filter(Boolean).join(" · ");
  if (r.type.includes("playlist")) return ["Playlist", a.curatorName].filter(Boolean).join(" · ");
  if (r.type.includes("station")) return "Station";
  return r.type;
};

export function TopBar({ queueOpen, onToggleQueue }: { queueOpen: boolean; onToggleQueue: () => void }) {
  const router = useStore(routerStore);
  const { sidebarOpen, lyricsOpen } = useStore(uiStore);
  return (
    <div className="topbar">
      <div className="topbar-side">
        <button
          className={`ctl-round ${sidebarOpen ? "" : "on"}`}
          onClick={() => toggleSidebar()}
          aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        >
          <SidebarIcon size={17} />
        </button>
        <div className="ctl-group ctl-nav">
          <button className="ctl-btn" onClick={back} disabled={router.index === 0} aria-label="Back" title="Back">
            <ChevronLeft size={17} />
          </button>
          <span className="ctl-sep" />
          <button className="ctl-btn" onClick={forward} disabled={router.index >= router.stack.length - 1} aria-label="Forward" title="Forward">
            <ChevronRight size={17} />
          </button>
        </div>
        {!sidebarOpen && <SearchBox compact />}
      </div>
      <TabStrip />
      <div className="topbar-side right">
        <div className="ctl-group">
          <button className="ctl-btn" onClick={() => openTab()} aria-label="New tab" title="New tab (Ctrl+T)">
            <Plus size={17} />
          </button>
          <button className={`ctl-btn ${lyricsOpen ? "on" : ""}`} onClick={() => toggleLyrics()} aria-label="Lyrics" title="Lyrics">
            <LyricsIcon size={17} />
          </button>
          <button className={`ctl-btn ${queueOpen ? "on" : ""}`} onClick={onToggleQueue} aria-label="Queue" title="Queue">
            <QueueIcon size={17} />
          </button>
        </div>
        <div className="window-controls-space" />
      </div>
    </div>
  );
}

/** Catalog search with Cider-style suggestions (lives at the top of the sidebar). */
export function SearchBox({ compact }: { compact?: boolean }) {
  const router = useStore(routerStore);
  const route = currentRoute(router);
  const [term, setTerm] = useState(route.name === "search" ? route.term : "");
  const [results, setResults] = useState<Resource[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const requestId = useRef(0);

  useEffect(() => {
    if (route.name !== "search") setTerm("");
    setOpen(false);
  }, [route]);

  useEffect(() => {
    const focus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener(focusSearchEvent, focus);
    return () => window.removeEventListener(focusSearchEvent, focus);
  }, []);

  const onChange = (value: string) => {
    setTerm(value);
    setActive(-1);
    clearTimeout(debounce.current);
    if (!value.trim()) {
      setResults([]);
      setOpen(false);
      return;
    }
    setOpen(true);
    setLoading(true);
    debounce.current = setTimeout(async () => {
      const id = ++requestId.current;
      try {
        const r = await suggestions(value.trim());
        if (id === requestId.current) setResults(r);
      } catch (err) {
        console.warn("[orchard] suggestions failed", err);
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    }, 180);
  };

  const fullSearch = () => {
    if (!term.trim()) return;
    clearTimeout(debounce.current);
    setOpen(false);
    navigate({ name: "search", term: term.trim() }, { replace: currentRoute().name === "search" });
    inputRef.current?.blur();
  };

  const choose = (r: Resource) => {
    setOpen(false);
    inputRef.current?.blur();
    const to = routeFor(r);
    if (to) navigate(to);
    else void playTracks([r]);
  };

  return (
      <div className={`search-wrap ${compact ? "compact" : ""}`}>
        <label className="search">
          <Search size={15} />
          <input
            ref={inputRef}
            value={term}
            placeholder="Search"
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            className={term ? "has-text" : ""}
            onFocus={() => term.trim() && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
                setActive((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(-1, i - 1));
              } else if (e.key === "Enter") {
                if (open && active >= 0 && results[active]) choose(results[active]);
                else fullSearch();
              } else if (e.key === "Escape") {
                setOpen(false);
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          {term && (
            <button
              className="search-clear"
              aria-label="Clear search"
              title="Clear"
              onMouseDown={(e) => e.preventDefault() /* keep focus */}
              onClick={(e) => {
                e.preventDefault();
                onChange("");
                inputRef.current?.focus();
              }}
            >
              <Close size={13} />
            </button>
          )}
        </label>
        {open && term.trim() && (
          <div className="suggest" onMouseDown={(e) => e.preventDefault() /* keep focus */}>
            {results.map((r, i) => {
              const isSong = r.type.includes("song");
              return (
                <div
                  key={`${r.type}-${r.id}`}
                  role="button"
                  tabIndex={-1}
                  className={`suggest-row ${i === active ? "active" : ""}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(r)}
                  onContextMenu={(e) => isSong && openTrackMenu(e, r)}
                >
                  <Artwork template={r.attributes?.artwork?.url} size={40} seed={r.attributes?.name} round={r.type.includes("artist")} />
                  <span className="title-text">
                    <span className="t-name">
                      <Marquee>{r.attributes?.name}</Marquee>
                      {r.attributes?.contentRating === "explicit" && <Explicit />}
                    </span>
                    <span className="t-sub">
                      <Marquee>{label(r)}</Marquee>
                    </span>
                  </span>
                  {isSong && (
                    <button
                      className="icon-btn suggest-more"
                      aria-label="More options"
                      title="More options"
                      onClick={(e) => {
                        e.stopPropagation();
                        openTrackMenu(e, r);
                      }}
                    >
                      <More size={16} />
                    </button>
                  )}
                </div>
              );
            })}
            {loading && results.length === 0 && <div className="suggest-status">Searching…</div>}
            {!loading && results.length === 0 && <div className="suggest-status">No results</div>}
            <button className={`suggest-all ${active === results.length ? "active" : ""}`} onClick={fullSearch}>
              <Search size={14} /> See all results for “{term.trim()}”
            </button>
          </div>
        )}
      </div>
  );
}

/**
 * Cider-style tabs: only shown with 2+ tabs; each keeps its own page history.
 * Drag a tab sideways to reorder (live, like a browser).
 */
function TabStrip() {
  const { tabs, active } = useStore(routerStore);
  const { titles } = useStore(titleStore);
  const stripRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: number; dx: number } | null>(null);
  const dragInfo = useRef<{ id: number; startX: number; moved: boolean; baseLeft: number } | null>(null);

  if (tabs.length < 2) return <div />;

  const onPointerDown = (e: React.PointerEvent, id: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".tab-close")) return;
    const el = e.currentTarget as HTMLElement;
    dragInfo.current = { id, startX: e.clientX, moved: false, baseLeft: el.getBoundingClientRect().left };
    el.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const info = dragInfo.current;
    if (!info) return;
    const dx = e.clientX - info.startX;
    if (!info.moved && Math.abs(dx) < 5) return;
    info.moved = true;
    // Where is the pointer relative to the other tabs' centers?
    const strip = stripRef.current;
    if (strip) {
      const els = [...strip.querySelectorAll<HTMLElement>(".tab")];
      const from = tabs.findIndex((t) => t.id === info.id);
      let to = from;
      els.forEach((el, i) => {
        if (i === from) return;
        const r = el.getBoundingClientRect();
        const mid = r.left + r.width / 2;
        if (i > from && e.clientX > mid) to = Math.max(to, i);
        if (i < from && e.clientX < mid) to = Math.min(to, i);
      });
      if (to !== from) {
        moveTab(from, to);
        // Keep the tab under the pointer after it jumps to its new slot.
        const target = els[to];
        if (target) {
          const shift = target.getBoundingClientRect().left - info.baseLeft;
          info.startX += shift;
          info.baseLeft += shift;
        }
      }
    }
    setDrag({ id: info.id, dx: e.clientX - info.startX });
  };

  const onPointerUp = (i: number) => {
    const info = dragInfo.current;
    dragInfo.current = null;
    setDrag(null);
    if (info && !info.moved) switchTab(i);
  };

  return (
    <div className="tabs" role="tablist" ref={stripRef}>
      {tabs.map((t, i) => {
        const label = routeLabel(t.stack[t.index], titles);
        const dragging = drag?.id === t.id;
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={i === active}
            className={`tab ${i === active ? "active" : ""} ${dragging ? "dragging" : ""}`}
            style={dragging ? { transform: `translateX(${drag!.dx}px)` } : undefined}
            onPointerDown={(e) => onPointerDown(e, t.id)}
            onPointerMove={onPointerMove}
            onPointerUp={() => onPointerUp(i)}
            onPointerCancel={() => {
              dragInfo.current = null;
              setDrag(null);
            }}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                closeTab(i);
              }
            }}
          >
            <Marquee className="tab-label">{label}</Marquee>
            <button
              className="tab-close"
              aria-label={`Close ${label}`}
              title="Close tab"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                closeTab(i);
              }}
            >
              <Close size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
