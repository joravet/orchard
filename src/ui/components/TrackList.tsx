import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import { isPopular } from "../musickit/popularity";
import type { Resource } from "../musickit/types";
import { formatTime, isPlayable } from "../lib/queue";
import type { SortKey, SortState } from "../lib/sort";
import { ScrollContext } from "../lib/hooks";
import { playerStore, playTracks, togglePlay } from "../state/player";
import { useStoreSelector } from "../state/store";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { openPlaylistPicker } from "./PlaylistPicker";
import { goToAlbum, goToArtist, openTrackMenu, openTracksMenu } from "./trackMenu";
import { queueMany } from "../state/player";
import { useLocalArtFor, localTrackById, qualityLabel } from "../state/local";
import { Close, Explicit, More, Pause, Play, PlusCircle } from "./icons";

const ROW = 54;
const OVERSCAN = 12;

/** The list that was clicked last (Ctrl+A selects all in it). */
let lastActiveList: symbol | null = null;

const isTyping = (e: Event) => {
  const el = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
};

type Props = {
  tracks: Resource[];
  /** "album" shows track numbers instead of artwork. */
  variant?: "default" | "album";
  showAlbum?: boolean;
  /** Called near the bottom (for infinite lists). */
  onEndReached?: () => void;
  /** Override playback (e.g. library songs that need to load everything first). */
  onPlay?: (index: number) => void;
  /** When given, column headers become sort buttons. */
  sort?: SortState;
  onSort?: (key: SortKey) => void;
  /** The playlist being shown (enables "Remove from Playlist"). */
  playlist?: Resource;
  /** Scroll to and flash this song (catalog or library id). */
  highlightId?: string;
  /**
   * Enables drag-to-reorder: called with the dragged rows' positions and the
   * drop position (both in this list's order; 0..length).
   */
  onReorder?: (from: number[], to: number) => void;
  /** Catalog ids of popular songs (albums): shown with a small dot. */
  popular?: Set<string>;
};

/** Virtualized track list - stays smooth with playlists of thousands of songs. */
export function TrackList({
  tracks,
  variant = "default",
  showAlbum = true,
  onEndReached,
  onPlay,
  sort,
  onSort,
  playlist,
  highlightId,
  onReorder,
  popular,
}: Props) {
  const scrollRef = useContext(ScrollContext);
  const listRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 60 });
  const { nowPlayingId, isPlaying } = useStoreSelector(playerStore, (s) => ({ nowPlayingId: s.nowPlaying?.id, isPlaying: s.isPlaying }));

  // "Go to Song": scroll the highlighted song into view once it's loaded.
  const highlightIndex = highlightId ? tracks.findIndex((t) => matchesId(t, highlightId)) : -1;
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    const scroller = scrollRef.current;
    const list = listRef.current;
    if (!scroller || !list || highlightIndex < 0 || scrolledFor.current === highlightId) return;
    scrolledFor.current = highlightId ?? null;
    const listTop = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, listTop + highlightIndex * ROW - scroller.clientHeight / 3), behavior: "smooth" });
  }, [highlightIndex, highlightId, scrollRef]);
  const endRef = useRef(onEndReached);
  endRef.current = onEndReached;

  useEffect(() => {
    const scroller = scrollRef.current;
    const list = listRef.current;
    if (!scroller || !list) return;
    const update = () => {
      const offset = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const viewTop = -offset;
      const start = Math.max(0, Math.floor(viewTop / ROW) - OVERSCAN);
      const end = Math.min(tracks.length, Math.ceil((viewTop + scroller.clientHeight) / ROW) + OVERSCAN);
      setRange((r) => (r.start === start && r.end === end ? r : { start, end }));
      if (end >= tracks.length - 20) endRef.current?.();
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      scroller.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [scrollRef, tracks.length]);

  const play = (index: number) => (onPlay ? onPlay(index) : void playTracks(tracks, index));

  // --- selection: click, Ctrl+click to add/remove, Shift+click for a range ---
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef<number | null>(null);
  const listId = useRef(Symbol("tracklist")).current;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const clearSelection = useCallback(() => setSelected((s) => (s.size ? new Set() : s)), []);
  const selectedTracks = useCallback(() => tracksRef.current.filter((t) => selectedRef.current.has(t.id)), []);

  const onSelect = useCallback((index: number, e: React.MouseEvent) => {
    lastActiveList = listId;
    const list = tracksRef.current;
    const id = list[index]?.id;
    if (!id) return;
    const additive = e.ctrlKey || e.metaKey;
    if (e.shiftKey && anchorRef.current !== null) {
      const [a, b] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
      setSelected((s) => {
        const n = additive ? new Set(s) : new Set<string>();
        for (let i = a; i <= b; i++) if (list[i]) n.add(list[i].id);
        return n;
      });
      return;
    }
    anchorRef.current = index;
    setSelected((s) => {
      if (!additive) return s.size === 1 && s.has(id) ? s : new Set([id]);
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }, [listId]);

  /** Right-click / "+" on a row: act on the whole selection if the row is part of it. */
  const groupFor = useCallback((index: number): Resource[] | null => {
    const t = tracksRef.current[index];
    if (t && selectedRef.current.has(t.id) && selectedRef.current.size > 1) return selectedTracks();
    if (t && !selectedRef.current.has(t.id)) {
      anchorRef.current = index;
      setSelected(new Set([t.id]));
    }
    return null;
  }, [selectedTracks]);

  // --- drag to reorder ---
  const [drag, setDrag] = useState<{ from: number[]; to: number; x: number; y: number; label: string } | null>(null);
  const reorderRef = useRef(onReorder);
  reorderRef.current = onReorder;
  const suppressClick = useRef(false);

  const startDrag = useCallback(
    (index: number, e: React.PointerEvent) => {
      if (!reorderRef.current || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if ((e.target as HTMLElement).closest("button, a, input")) return;
      const sx = e.clientX;
      const sy = e.clientY;
      let active = false;
      let raf = 0;
      let last = { x: sx, y: sy };
      let current: { from: number[]; to: number } | null = null;

      const list = tracksRef.current;
      const t = list[index];
      const group = t && selectedRef.current.has(t.id) && selectedRef.current.size > 1;
      const from = group ? list.map((x, i) => (selectedRef.current.has(x.id) ? i : -1)).filter((i) => i >= 0) : [index];
      const label = from.length > 1 ? `${from.length} songs` : (t?.attributes?.name ?? "Song");

      const dropAt = (y: number) => {
        const top = listRef.current?.getBoundingClientRect().top ?? 0;
        return Math.max(0, Math.min(tracksRef.current.length, Math.round((y - top) / ROW)));
      };
      const update = () => {
        current = { from, to: dropAt(last.y) };
        setDrag({ ...current, x: last.x, y: last.y, label });
      };
      // Scroll when dragging near the top/bottom edge of the page.
      const autoScroll = () => {
        const sc = scrollRef.current;
        if (sc && active) {
          const r = sc.getBoundingClientRect();
          const bottomEdge = r.bottom - 110; // the floating player bar
          const dy = last.y < r.top + 70 ? -Math.ceil((r.top + 70 - last.y) / 4) : last.y > bottomEdge ? Math.ceil((last.y - bottomEdge) / 4) : 0;
          if (dy) {
            sc.scrollTop += Math.max(-40, Math.min(40, dy));
            update();
          }
        }
        raf = requestAnimationFrame(autoScroll);
      };
      const move = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        if (!active) {
          if (Math.abs(ev.clientY - sy) < 6 && Math.abs(ev.clientX - sx) < 6) return;
          active = true;
          raf = requestAnimationFrame(autoScroll);
        }
        update();
      };
      const finish = (commit: boolean) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("keydown", key, true);
        cancelAnimationFrame(raf);
        if (!active) return;
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
        setDrag(null);
        if (commit && current) {
          const { from: f, to } = current;
          const contiguous = f.every((v, i) => i === 0 || v === f[i - 1] + 1);
          const noop = contiguous && to >= f[0] && to <= f[f.length - 1] + 1;
          if (!noop) reorderRef.current?.(f, to);
        }
      };
      const up = () => finish(true);
      const key = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          finish(false);
        }
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("keydown", key, true);
    },
    [scrollRef]
  );

  const onSelectGuarded = useCallback(
    (index: number, e: React.MouseEvent) => {
      if (suppressClick.current) return;
      onSelect(index, e);
    },
    [onSelect]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectedRef.current.size) clearSelection();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "a" && lastActiveList === listId && !isTyping(e)) {
        e.preventDefault();
        e.stopPropagation();
        setSelected(new Set(tracksRef.current.filter(isPlayable).map((t) => t.id)));
      }
    };
    // Clicking anywhere outside the list clears the selection.
    const onDown = (e: MouseEvent) => {
      if (!selectedRef.current.size || e.button !== 0) return;
      const path = e.composedPath();
      if (listRef.current && path.includes(listRef.current)) return;
      if (path.some((n) => n instanceof HTMLElement && n.classList?.contains("track-head"))) return;
      if (path.some((n) => n instanceof HTMLElement && (n.classList?.contains("menu-backdrop") || n.classList?.contains("picker") || n.classList?.contains("modal")))) return;
      clearSelection();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      if (lastActiveList === listId) lastActiveList = null;
    };
  }, [listId, clearSelection]);
  const multiDisc = variant === "album" && tracks.some((t) => (t.attributes?.discNumber ?? 1) > 1);

  const rows = [];
  for (let i = range.start; i < range.end; i++) {
    const t = tracks[i];
    if (!t) continue;
    rows.push(
      <TrackRow
        key={`${t.id}-${i}`}
        track={t}
        index={i}
        top={i * ROW}
        variant={variant}
        showAlbum={showAlbum}
        multiDisc={multiDisc}
        current={isCurrent(t, nowPlayingId)}
        playing={isPlaying}
        onPlay={play}
        playlist={playlist}
        highlighted={i === highlightIndex}
        selected={selected.has(t.id)}
        onSelect={onSelectGuarded}
        onDragStart={onReorder ? startDrag : undefined}
        dragging={!!drag && drag.from.includes(i)}
        popular={isPopular(t, popular)}
        groupFor={groupFor}
        clearSelection={clearSelection}
      />
    );
  }

  return (
    <div className={`tracklist ${showAlbum ? "with-album" : ""} ${drag ? "dragging" : ""}`}>
      {selected.size > 1 ? (
        <SelectionBar count={selected.size} tracks={selectedTracks} playlist={playlist} onClear={clearSelection} />
      ) : (
        <div className="track-head">
          <HeadCell label="#" k="playlist" className="c-idx" sort={sort} onSort={onSort} />
          <HeadCell label="Title" k="title" sort={sort} onSort={onSort} />
          {showAlbum && <HeadCell label="Album" k="album" sort={sort} onSort={onSort} />}
          <span className="c-act" />
          <HeadCell label="Time" k="duration" className="c-dur" sort={sort} onSort={onSort} />
        </div>
      )}
      <div ref={listRef} className={`track-body ${onReorder ? "reorderable" : ""}`} style={{ height: tracks.length * ROW }}>
        {rows}
        {drag && <div className="drop-line" style={{ top: drag.to * ROW - 1 }} />}
        {drag && (
          <div className="drag-ghost" style={{ position: "fixed", left: drag.x + 14, top: drag.y + 10 }}>
            {drag.label}
          </div>
        )}
      </div>
    </div>
  );
}

/** Replaces the column header while several songs are selected. */
function SelectionBar({ count, tracks, playlist, onClear }: { count: number; tracks: () => Resource[]; playlist?: Resource; onClear: () => void }) {
  return (
    <div className="track-head selection-bar">
      <span className="sel-count">{count} selected</span>
      <button
        className="sel-btn primary"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openPlaylistPicker(tracks(), { x: r.left, y: r.bottom + 6 });
        }}
      >
        <PlusCircle size={14} /> Add<span className="sel-wide">to Playlist</span>
      </button>
      <button className="sel-btn" onClick={() => void queueMany(tracks(), "playNext")}>
        Play Next
      </button>
      <button className="sel-btn" onClick={() => void queueMany(tracks(), "playLater")}>
        Play Later
      </button>
      <button className="sel-btn" onClick={(e) => openTracksMenu(e, tracks(), { playlist, onDone: onClear })}>
        More…
      </button>
      <span style={{ flex: 1 }} />
      <span className="muted small sel-hint">Ctrl+click to add · Shift+click for a range</span>
      <button className="icon-btn" onClick={onClear} title="Clear selection (Esc)" aria-label="Clear selection">
        <Close size={14} />
      </button>
    </div>
  );
}

function HeadCell({
  label,
  k,
  className = "",
  sort,
  onSort,
}: {
  label: string;
  k: SortKey;
  className?: string;
  sort?: SortState;
  onSort?: (key: SortKey) => void;
}) {
  if (!onSort) return <span className={className}>{label}</span>;
  const active = sort?.key === k;
  return (
    <button
      className={`head-btn ${className} ${active ? "active" : ""}`}
      onClick={() => onSort(k)}
      title={k === "playlist" ? "Sort by playlist order" : `Sort by ${label.toLowerCase()}`}
    >
      {label}
      {active && <span className="sort-arrow">{sort!.dir === "asc" ? "▲" : "▼"}</span>}
    </button>
  );
}

function matchesId(t: Resource, id: string): boolean {
  const pp = t.attributes?.playParams;
  return t.id === id || pp?.id === id || pp?.catalogId === id;
}

function isCurrent(t: Resource, nowId: string | undefined): boolean {
  if (!nowId) return false;
  const pp = t.attributes?.playParams;
  return t.id === nowId || pp?.id === nowId || pp?.catalogId === nowId;
}

type RowProps = {
  popular?: boolean;
  track: Resource;
  index: number;
  top: number;
  variant: "default" | "album";
  showAlbum: boolean;
  multiDisc: boolean;
  current: boolean;
  playing: boolean;
  onPlay: (i: number) => void;
  playlist?: Resource;
  highlighted: boolean;
  selected: boolean;
  onSelect: (index: number, e: React.MouseEvent) => void;
  groupFor: (index: number) => Resource[] | null;
  onDragStart?: (index: number, e: React.PointerEvent) => void;
  dragging?: boolean;
  clearSelection: () => void;
};

const TrackRow = memo(function TrackRow({
  track,
  index,
  top,
  variant,
  showAlbum,
  multiDisc,
  current,
  playing,
  onPlay,
  playlist,
  highlighted,
  selected,
  onSelect,
  groupFor,
  clearSelection,
  onDragStart,
  dragging,
  popular,
}: RowProps) {
  const a = track.attributes ?? {};
  const playable = isPlayable(track);
  const local = track.type === "local-songs";
  const localInfo = local ? localTrackById(track.id) : undefined;
  const localArt = useLocalArtFor(local ? undefined : a.name, a.artistName, 96);
  const num = variant === "album" ? (multiDisc ? `${a.discNumber ?? 1}-${a.trackNumber ?? ""}` : a.trackNumber) : index + 1;

  const menu = (e: React.MouseEvent) => {
    const group = groupFor(index);
    if (group) openTracksMenu(e, group, { playlist, onDone: clearSelection });
    else openTrackMenu(e, track, { playlist, play: () => onPlay(index) });
  };

  const pickPlaylists = (e: React.MouseEvent) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openPlaylistPicker(groupFor(index) ?? track, { x: r.left - 300, y: r.bottom + 4 });
  };

  return (
    <div
      className={`track ${current ? "is-current" : ""} ${playable ? "" : "is-disabled"} ${highlighted ? "is-highlight" : ""} ${selected ? "is-selected" : ""} ${dragging ? "is-dragging" : ""}`}
      style={{ transform: `translateY(${top}px)` }}
      onMouseDown={(e) => e.shiftKey && e.preventDefault() /* no text selection on Shift+click */}
      onPointerDown={onDragStart ? (e) => onDragStart(index, e) : undefined}
      onDragStart={(e) => e.preventDefault()}
      onClick={(e) => onSelect(index, e)}
      onDoubleClick={(e) => !e.ctrlKey && !e.metaKey && !e.shiftKey && playable && onPlay(index)}
      onContextMenu={menu}
      title={playable ? undefined : "Not available"}
    >
      <span className="c-idx">
        {popular && <span className="popular-dot" title="Popular" />}
        <span className="idx-num">{current && playing ? <Bars /> : num}</span>
        <button
          className="idx-play"
          onClick={() => (current ? void togglePlay() : playable && onPlay(index))}
          aria-label={current && playing ? "Pause" : "Play"}
        >
          {current && playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
      </span>
      <span className="c-title">
        {variant !== "album" && <Artwork template={a.artwork?.url} size={40} seed={a.name} fallbackSrc={localArt} />}
        <span className="title-text">
          <span className="t-name">
            <Marquee>{a.name}</Marquee>
            {a.contentRating === "explicit" && <Explicit />}
          </span>
          <span className="t-sub">
            {local ? (
              <>
                {localInfo && <span className={`q-badge ${localInfo.lossless ? "lossless" : ""}`}>{qualityLabel(localInfo)}</span>}
                <Marquee>{a.artistName}</Marquee>
              </>
            ) : (
              <button className="row-link" onClick={(e) => (e.stopPropagation(), void goToArtist(track, e))} onDoubleClick={(e) => e.stopPropagation()}>
                <Marquee>{a.artistName}</Marquee>
              </button>
            )}
          </span>
        </span>
      </span>
      {showAlbum && (
        <span className="c-album">
          {local ? (
            <Marquee>{a.albumName}</Marquee>
          ) : (
            <button className="row-link" onClick={(e) => (e.stopPropagation(), void goToAlbum(track))} onDoubleClick={(e) => e.stopPropagation()}>
              <Marquee>{a.albumName}</Marquee>
            </button>
          )}
        </span>
      )}
      <span className="c-act">
        <button
          className="act-btn"
          hidden={local}
          onClick={pickPlaylists}
          onDoubleClick={(e) => e.stopPropagation()}
          title="Add to playlist"
          aria-label="Add to playlist"
        >
          <PlusCircle size={17} />
        </button>
        <button
          className="act-btn more-btn"
          onClick={(e) => {
            e.stopPropagation();
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const at = { clientX: r.left, clientY: r.bottom + 4, preventDefault() {} } as unknown as React.MouseEvent;
            const group = groupFor(index);
            if (group) openTracksMenu(at, group, { playlist, onDone: clearSelection });
            else openTrackMenu(at, track, { playlist, play: () => onPlay(index) });
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title="More"
          aria-label="More"
        >
          <More size={17} />
        </button>
      </span>
      <span className="c-dur">{a.durationInMillis ? formatTime(a.durationInMillis / 1000) : ""}</span>
    </div>
  );
});

function Bars() {
  return (
    <span className="eq-bars" aria-label="Playing">
      <i />
      <i />
      <i />
    </span>
  );
}
