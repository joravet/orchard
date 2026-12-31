/**
 * Cider-style queue: shuffle/repeat toolbar, an "N items" pill (double-click
 * clears Up Next), Now Playing with optional history, and Up Next rows with
 * hover controls (play, remove, … menu) that drag to a new spot. Footer shows time left and end time.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RepeatMode } from "../musickit/types";
import {
  clearUpNext,
  cycleRepeat,
  jumpTo,
  moveInQueue,
  playerStore,
  queueItemResource,
  removeFromQueue,
  timeStore,
  toggleShuffle,
  type QueueEntry,
} from "../state/player";
import { useStore, useStoreSelector } from "../state/store";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { useLocalArtFor } from "../state/local";
import { openTrackMenu } from "./trackMenu";
import { Clock, Close, Explicit, History, MinusCircleFilled, More, Play, Repeat, Shuffle, Trash } from "./icons";

const MAX_SHOWN = 400;

export function QueuePanel({ onClose }: { onClose: () => void }) {
  const { queue, position, shuffle, repeat } = useStoreSelector(playerStore, (s) => ({ queue: s.queue, position: s.position, shuffle: s.shuffle, repeat: s.repeat }));
  const [showHistory, setShowHistory] = useState(false);
  const currentRef = useRef<HTMLDivElement>(null);
  const { listRef, rowsRef, drag, startDrag } = useQueueDrag();

  const pos = Math.max(-1, position);
  const history = pos > 0 ? queue.slice(0, pos) : [];
  const current = pos >= 0 ? queue[pos] : undefined;
  const upcoming = queue.slice(pos + 1);
  const shown = Math.min(MAX_SHOWN, upcoming.length);
  const rows = useRowWindow(listRef, rowsRef, shown, `${pos} ${showHistory}`);

  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "nearest" });
  }, [position]);

  return (
    <aside className="queue">
      <div className="queue-toolbar">
        <div className="queue-modes">
          <button className={`icon-btn ${shuffle ? "on" : ""}`} onClick={() => void toggleShuffle()} title="Shuffle" aria-label="Shuffle">
            <Shuffle size={16} />
          </button>
          <button
            className={`icon-btn ${repeat !== RepeatMode.none ? "on" : ""}`}
            onClick={cycleRepeat}
            title={repeat === RepeatMode.one ? "Repeat one" : repeat === RepeatMode.all ? "Repeat all" : "Repeat off"}
            aria-label="Repeat"
          >
            <Repeat size={16} one={repeat === RepeatMode.one} />
          </button>
        </div>
        <ClearPill count={upcoming.length} />
        <button className="icon-btn" onClick={onClose} aria-label="Close queue" title="Close">
          <Close size={15} />
        </button>
      </div>

      <div className={`queue-list ${drag ? "dragging" : ""}`} ref={listRef}>
        <div className="queue-section-head">
          <h3>Now Playing</h3>
          {history.length > 0 && (
            <button className={`queue-badge ${showHistory ? "on" : ""}`} onClick={() => setShowHistory((v) => !v)} title="Previously played">
              <History size={13} /> {history.length}
            </button>
          )}
        </div>
        {showHistory &&
          history.slice(-MAX_SHOWN).map((entry, i) => {
            const index = history.length > MAX_SHOWN ? history.length - MAX_SHOWN + i : i;
            return <QueueRow key={`h-${entry.id}-${index}`} entry={entry} index={index} kind="history" />;
          })}
        {current ? (
          <div ref={currentRef}>
            <QueueRow entry={current} index={pos} kind="current" />
          </div>
        ) : (
          <div className="empty small">Nothing playing.</div>
        )}

        <div className="queue-section-head">
          <h3>Up Next</h3>
          <span className="muted small">
            {upcoming.length} track{upcoming.length === 1 ? "" : "s"}
          </span>
        </div>
        {upcoming.length === 0 && <div className="empty small">Nothing queued.</div>}
        <div className="queue-upnext" ref={rowsRef} style={{ paddingTop: rows.start * rows.height, paddingBottom: (shown - rows.end) * rows.height }}>
          {withStableKeys(upcoming.slice(0, rows.end)).slice(rows.start).map(({ entry, key }, n) => {
            const i = pos + 1 + rows.start + n;
            return <QueueRow key={key} entry={entry} index={i} kind="upcoming" onDragStart={startDrag} dragging={drag?.id === entry.id && drag.from === i} />;
          })}
          {drag && <div className="drop-line" style={{ top: drag.lineY - 1 }} />}
        </div>
        {drag && (
          <div className="drag-ghost" style={{ position: "fixed", left: drag.x + 14, top: drag.y + 10 }}>
            {drag.label}
          </div>
        )}
        {upcoming.length > MAX_SHOWN && <div className="muted small pad-s">+ {upcoming.length - MAX_SHOWN} more</div>}
      </div>

      <QueueFooter upcoming={upcoming} />
    </aside>
  );
}

/**
 * Which Up Next rows to draw: the ones on screen and a few around them. All 400
 * at once are 9,000 elements (about 25 MB). `layout` changes when rows move
 * for another reason than scrolling.
 */
function useRowWindow(listRef: React.RefObject<HTMLDivElement | null>, rowsRef: React.RefObject<HTMLDivElement | null>, count: number, layout: string) {
  const [win, setWin] = useState({ start: 0, end: 40, height: 56 });
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const box = rowsRef.current;
      if (!box) return;
      const height = box.querySelector<HTMLElement>(".queue-item")?.offsetHeight || 56;
      const above = list.getBoundingClientRect().top - box.getBoundingClientRect().top;
      // In steps of 8 rows, so scrolling doesn't redraw the panel at every row.
      const start = Math.max(0, Math.floor((above / height - 8) / 8) * 8);
      const end = Math.max(start, Math.ceil(((above + list.clientHeight) / height + 8) / 8) * 8);
      setWin((w) => (w.start === start && w.end === end && w.height === height ? w : { start, end, height }));
    };
    update();
    list.addEventListener("scroll", update, { passive: true });
    const resized = new ResizeObserver(update);
    resized.observe(list);
    return () => {
      list.removeEventListener("scroll", update);
      resized.disconnect();
    };
  }, [listRef, rowsRef, count, layout]);
  const start = Math.min(win.start, Math.max(0, count - 1));
  return { start, end: Math.min(count, Math.max(win.end, start + 1)), height: win.height };
}

type QueueDrag = { from: number; to: number; id: string; label: string; lineY: number; x: number; y: number };

/** Drag an Up Next row to a new spot: a line shows where it lands, the list scrolls near its edges, Esc cancels. */
function useQueueDrag() {
  const listRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<QueueDrag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []); // the panel closed mid-drag

  const startDrag = useCallback((from: number, entry: QueueEntry, e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let x = sx;
    let y = sy;
    let raf = 0;
    let current: QueueDrag | null = null;

    const update = () => {
      const box = rowsRef.current;
      const row = box?.querySelector<HTMLElement>(".queue-item");
      if (!box || !row) return;
      // Rows are all the same height; the panel only shows the first few hundred.
      const { queue, position } = playerStore.get();
      const first = Math.max(-1, position) + 1;
      const count = Math.min(MAX_SHOWN, queue.length - first);
      const slot = Math.max(0, Math.min(count, Math.round((y - box.getBoundingClientRect().top) / row.offsetHeight)));
      current = { from, to: first + slot, id: entry.id, label: entry.title, lineY: slot * row.offsetHeight, x, y };
      setDrag(current);
    };
    const autoScroll = () => {
      const list = listRef.current;
      if (list) {
        const r = list.getBoundingClientRect();
        const dy = y < r.top + 40 ? (y - r.top - 40) / 4 : y > r.bottom - 40 ? (y - r.bottom + 40) / 4 : 0;
        const before = list.scrollTop;
        if (dy) list.scrollTop += Math.max(-24, Math.min(24, dy));
        if (list.scrollTop !== before) update();
      }
      raf = requestAnimationFrame(autoScroll);
    };
    const move = (ev: PointerEvent) => {
      x = ev.clientX;
      y = ev.clientY;
      if (!current) {
        if (Math.abs(y - sy) < 6 && Math.abs(x - sx) < 6) return;
        raf = requestAnimationFrame(autoScroll);
      }
      update();
    };
    const end = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", drop, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("keydown", key, true);
      cancelAnimationFrame(raf);
      stop.current = null;
      setDrag(null);
    };
    const drop = () => {
      const d = current;
      end();
      if (d) void moveInQueue(d.from, d.to, d.id).catch((err) => console.error("[orchard] queue move failed", err));
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !current) return;
      ev.stopPropagation();
      end();
    };
    stop.current?.();
    stop.current = end;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", drop, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("keydown", key, true);
  }, []);

  return { listRef, rowsRef, drag, startDrag };
}

/** Keys that survive removals above a row (id + which copy of that song), so
 *  removing one song doesn't re-create every row below it. */
function withStableKeys(entries: QueueEntry[]): { entry: QueueEntry; key: string }[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const n = (seen.get(entry.id) ?? 0) + 1;
    seen.set(entry.id, n);
    return { entry, key: `u-${entry.id}-${n}` };
  });
}

/** "N items" -> click shows a trash can -> click again clears Up Next. */
function ClearPill({ count }: { count: number }) {
  const [armed, setArmed] = useState(false);
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={`queue-pill ${armed ? "armed" : ""}`}
      title={armed ? "Click again to clear Up Next" : "Clear Up Next"}
      aria-label={armed ? "Confirm clear Up Next" : `${count} items, click to clear`}
      disabled={count === 0 && !clearing}
      onClick={() => {
        if (clearing) return;
        if (!armed) return setArmed(true);
        setArmed(false);
        setClearing(true);
        afterPaint(() => void clearUpNext().finally(() => setClearing(false)));
      }}
      onMouseLeave={() => setArmed(false)}
    >
      {clearing ? (
        <>
          <span className="spinner tiny" /> Clearing…
        </>
      ) : armed ? (
        <Trash size={17} />
      ) : (
        `${count} item${count === 1 ? "" : "s"}`
      )}
    </button>
  );
}

/** Runs `fn` after the browser has painted, so instant feedback shows before heavy work. */
const afterPaint = (fn: () => void) => requestAnimationFrame(() => setTimeout(fn, 0));

type RowProps = {
  entry: QueueEntry;
  index: number;
  kind: "history" | "current" | "upcoming";
  onDragStart?: (index: number, entry: QueueEntry, e: React.PointerEvent) => void;
  dragging?: boolean;
};

const QueueRow = memo(function QueueRow({ entry, index, kind, onDragStart, dragging }: RowProps) {
  const [removing, setRemoving] = useState(false);
  useEffect(() => setRemoving(false), [entry]); // a reused row now shows another song
  const localArt = useLocalArtFor(entry.title, entry.artist, 96);
  const menu = (e: React.MouseEvent) => {
    e.stopPropagation();
    const track = queueItemResource(index);
    if (track) openTrackMenu(e, track, { play: () => void jumpTo(index) });
  };
  return (
    <div
      className={`queue-item ${kind === "current" ? "is-current" : ""} ${kind === "history" ? "is-history" : ""} ${removing ? "is-removing" : ""} ${dragging ? "is-dragging" : ""}`}
      onDoubleClick={() => void jumpTo(index)}
      onContextMenu={menu}
      onPointerDown={onDragStart ? (e) => onDragStart(index, entry, e) : undefined}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="q-art">
        <Artwork template={entry.artwork} size={44} seed={entry.title} fallbackSrc={localArt} />
        {kind !== "current" && (
          <button className="q-play" onClick={() => void jumpTo(index)} aria-label={`Play ${entry.title}`} title="Play">
            <Play size={14} />
          </button>
        )}
        {kind === "upcoming" && (
          <button
            className="q-remove"
            onClick={(e) => {
              e.stopPropagation();
              if (removing) return;
              setRemoving(true);
              afterPaint(() => void removeFromQueue(index).catch(() => setRemoving(false)));
            }}
            aria-label="Remove from queue"
            title="Remove from queue"
          >
            <MinusCircleFilled size={16} />
          </button>
        )}
      </div>
      <span className="title-text">
        <span className="t-name">
          <Marquee>{entry.title}</Marquee>
          {entry.explicit && <Explicit />}
        </span>
        <span className="t-sub">
          <Marquee>{[entry.artist, entry.album].filter(Boolean).join(" — ")}</Marquee>
        </span>
      </span>
      <button className="q-more" onClick={menu} aria-label="More" title="More">
        <More size={16} />
      </button>
    </div>
  );
});

function QueueFooter({ upcoming }: { upcoming: QueueEntry[] }) {
  const { time, duration } = useStore(timeStore);
  const restMs = useMemo(() => upcoming.reduce((s, e) => s + e.duration, 0), [upcoming]);
  const remaining = Math.max(0, duration - time) + restMs / 1000;
  if (remaining < 1) return null;
  const h = Math.floor(remaining / 3600);
  const m = Math.round((remaining % 3600) / 60);
  const ends = new Date(Date.now() + remaining * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return (
    <div className="queue-foot">
      <span className="queue-time" title="Time left in the queue and when it ends">
        <Clock size={13} /> {h ? `${h}h ${m}m` : `${m}m`} → {ends}
      </span>
    </div>
  );
}
