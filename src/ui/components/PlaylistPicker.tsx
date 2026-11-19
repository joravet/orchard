/**
 * Spotify-style "Add to playlist" popover: shows which of your playlists a
 * song is already in, and toggles it in/out of any playlist with one click.
 * Works for several songs at once too (a dash means "some of them").
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Resource } from "../musickit/types";
import { normalizeText } from "../lib/ids";
import { peekCollection, revalidate } from "../state/collections";
import {
  addManyToPlaylist,
  canEdit,
  isIndexed,
  libraryStore,
  newPlaylist,
  playlistsContaining,
  removeManyFromPlaylist,
  startIndexing,
} from "../state/membership";
import { notify } from "../state/player";
import { createStore, useStore } from "../state/store";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { Search } from "./icons";

const pickerStore = createStore<{ tracks: Resource[] | null; x: number; y: number }>({ tracks: null, x: 0, y: 0 });

export function openPlaylistPicker(songs: Resource | Resource[], anchor: { x: number; y: number }): void {
  const tracks = Array.isArray(songs) ? songs : [songs];
  if (!tracks.length) return;
  pickerStore.set({ tracks, x: anchor.x, y: anchor.y });
  void startIndexing();
}

const close = () => pickerStore.set({ tracks: null });
const nf = new Intl.NumberFormat();

export function PlaylistPickerHost() {
  const { tracks, x, y } = useStore(pickerStore);
  if (!tracks) return null;
  return <Picker key={tracks.map((t) => t.id).join(",")} tracks={tracks} x={x} y={y} />;
}

type Have = "none" | "some" | "all";

function Picker({ tracks, x, y }: { tracks: Resource[]; x: number; y: number }) {
  const track = tracks[0];
  const multi = tracks.length > 1;
  const lib = useStore(libraryStore); // re-renders as the index fills in
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  // Staged changes, applied when you click Done: playlistId -> should contain?
  const [desired, setDesired] = useState<Map<string, boolean>>(new Map());
  const [newLists, setNewLists] = useState<string[]>([]);
  const [checking, setChecking] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const dragged = useRef(false);

  // Keep the whole popover on screen with a margin, centered vertically on
  // where it was opened. It grows as playlists load, so re-check on resize.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const M = 24;
    const place = () => {
      // offset sizes ignore the opening animation's scale
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      setPos((p) => {
        const want = dragged.current ? p : { left: x, top: y - height * 0.45 };
        const left = Math.round(Math.max(M, Math.min(want.left, window.innerWidth - width - M)));
        const top = Math.round(Math.max(M, Math.min(want.top, window.innerHeight - height - M)));
        return p.left === left && p.top === top ? p : { left, top };
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [x, y]);

  /** Drag the popover around by its header. */
  const startDrag = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
    const el = ref.current;
    if (!el) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, left: pos.left, top: pos.top };
    const head = e.currentTarget as HTMLElement;
    head.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      dragged.current = true;
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      setPos({
        left: Math.max(8, Math.min(start.left + ev.clientX - start.x, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(start.top + ev.clientY - start.y, window.innerHeight - height - 8)),
      });
    };
    const up = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  };

  useEffect(() => {
    searchRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // playlistId -> how many of the songs it already has
  const counts = useMemo(() => countContaining(tracks), [tracks, lib.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const have = (id: string): Have => {
    const n = counts.get(id) ?? 0;
    return n === 0 ? "none" : n >= tracks.length ? "all" : "some";
  };
  const isChecked = (id: string) => desired.get(id) ?? have(id) === "all";
  const containing = counts;

  const { savedIn, others } = useMemo(() => {
    const q = normalizeText(query.trim());
    const editable = lib.playlists
      .filter(canEdit)
      .filter((p) => !q || normalizeText(p.attributes?.name ?? "").includes(q))
      .sort((a, b) => (a.attributes?.name ?? "").localeCompare(b.attributes?.name ?? "", undefined, { sensitivity: "base", numeric: true }));
    // Sections follow what's saved on Apple, so rows don't jump around while you toggle.
    return {
      savedIn: editable.filter((p) => containing.has(p.id)),
      others: editable.filter((p) => !containing.has(p.id)),
    };
  }, [lib.playlists, containing, query]);

  const changeCount = desired.size + newLists.length;

  const toggle = async (p: Resource) => {
    if (checking.has(p.id) || saving) return;
    // Not indexed yet: find out whether the song is already in it first.
    if (!isIndexed(p.id)) {
      setChecking((s) => new Set(s).add(p.id));
      try {
        await revalidate("playlist", p.id, { knownMeta: p });
      } catch {
        /* treat as not containing */
      }
      setChecking((s) => {
        const n = new Set(s);
        n.delete(p.id);
        return n;
      });
    }
    const n0 = countContaining(tracks).get(p.id) ?? 0;
    const now: Have = n0 === 0 ? "none" : n0 >= tracks.length ? "all" : "some";
    setDesired((d) => {
      const n = new Map(d);
      const cur = n.get(p.id);
      // all:  keep -> remove -> keep;  none: keep -> add -> keep;
      // some: keep -> add the rest -> remove all -> keep
      let next: boolean | undefined;
      if (now === "all") next = cur === undefined ? false : undefined;
      else if (now === "none") next = cur === undefined ? true : undefined;
      else next = cur === undefined ? true : cur === true ? false : undefined;
      if (next === undefined) n.delete(p.id);
      else n.set(p.id, next);
      return n;
    });
  };

  const stageNew = () => {
    const name = newName.trim();
    if (!name) return;
    setNewLists((l) => [...l, name]);
    setNewName("");
    setCreating(false);
  };

  const done = async () => {
    if (changeCount === 0) return close();
    setSaving(true);
    const byId = new Map(lib.playlists.map((p) => [p.id, p]));
    const added: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    for (const [pid, want] of desired) {
      const name = byId.get(pid)?.attributes?.name ?? "playlist";
      try {
        const inIt = playlistsContaining;
        if (want) await addManyToPlaylist(pid, tracks.filter((t) => !inIt(t).has(pid)));
        else await removeManyFromPlaylist(pid, tracks.filter((t) => inIt(t).has(pid)));
        (want ? added : removed).push(name);
      } catch (err) {
        console.error("[orchard] playlist edit failed", err);
        failed.push(`${name} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    for (const name of newLists) {
      try {
        await newPlaylist(name, tracks);
        added.push(name);
      } catch (err) {
        failed.push(`new playlist “${name}” (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    close();
    const what = multi ? `${tracks.length} songs` : "";
    const parts = [
      added.length ? `${what ? `Added ${what}` : "Added"} to ${list(added)}` : "",
      removed.length ? `Removed from ${list(removed)}` : "",
    ].filter(Boolean);
    if (failed.length) notify(`${parts.join(". ")}${parts.length ? ". " : ""}Failed: ${failed.join("; ")}`, 10_000);
    else notify(parts.join(". "), 3500);
  };

  const row = (p: Resource) => {
    const checked = isChecked(p.id);
    const changed = desired.has(p.id);
    const partial = !changed && have(p.id) === "some";
    const known = isIndexed(p.id);
    const busy = checking.has(p.id);
    const count = peekCollection("playlist", p.id)?.tracks.length;
    return (
      <button key={p.id} className={`pick-row ${changed ? "changed" : ""}`} onClick={() => void toggle(p)} disabled={saving}>
        <Artwork template={p.attributes?.artwork?.url} size={40} seed={p.attributes?.name} />
        <span className="title-text">
          <span className="t-name">
            <Marquee>{p.attributes?.name}</Marquee>
          </span>
          <span className="t-sub">
            {changed
              ? checked
                ? multi && have(p.id) === "some"
                  ? `Will add the other ${tracks.length - (counts.get(p.id) ?? 0)}`
                  : "Will be added"
                : "Will be removed"
              : partial
                ? `Has ${counts.get(p.id)} of ${tracks.length}`
                : count !== undefined
                  ? `${nf.format(count)} songs`
                  : known
                    ? ""
                    : "Checking…"}
          </span>
        </span>
        <Check on={checked} partial={partial} busy={busy || (!known && lib.indexing && !changed)} />
      </button>
    );
  };

  const total = lib.playlists.filter(canEdit).length;

  return (
    <div className="menu-backdrop" onMouseDown={close} onContextMenu={(e) => (e.preventDefault(), close())}>
      <div className="picker" ref={ref} style={pos} onMouseDown={(e) => e.stopPropagation()}>
        <div className="picker-head" onPointerDown={startDrag}>
          <div className="picker-title">Add to playlist</div>
          {multi ? (
            <div className="picker-song">{tracks.length} songs</div>
          ) : (
            <div className="picker-song" title={track.attributes?.name}>
              {track.attributes?.name}
              {track.attributes?.artistName ? ` · ${track.attributes.artistName}` : ""}
            </div>
          )}
        </div>
        <label className="picker-search">
          <Search size={14} />
          <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a playlist" spellCheck={false} />
        </label>
        {creating ? (
          <div className="picker-new">
            <input
              autoFocus
              value={newName}
              placeholder="Playlist name"
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") stageNew();
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setCreating(false);
                }
              }}
            />
            <button className="btn btn-primary small-btn" onClick={stageNew} disabled={!newName.trim()}>
              Add
            </button>
          </div>
        ) : (
          <button className="pick-new-btn" onClick={() => setCreating(true)} disabled={saving}>
            <span className="plus">+</span> New playlist
          </button>
        )}
        <div className="picker-list">
          {lib.indexing && (
            <div className="picker-status">
              <span className="spinner tiny" /> Checking your playlists… {lib.indexedCount}/{total}
            </div>
          )}
          {newLists.length > 0 && <div className="picker-label">New</div>}
          {newLists.map((name, i) => (
            <button key={`new-${i}`} className="pick-row changed" onClick={() => setNewLists((l) => l.filter((_, j) => j !== i))} disabled={saving}>
              <Artwork size={40} seed={name} />
              <span className="title-text">
                <span className="t-name">
                  <Marquee>{name}</Marquee>
                </span>
                <span className="t-sub">Will be created · click to undo</span>
              </span>
              <Check on />
            </button>
          ))}
          {savedIn.length > 0 && <div className="picker-label">Saved in</div>}
          {savedIn.map(row)}
          {others.length > 0 && <div className="picker-label">{savedIn.length ? "Other playlists" : "Your playlists"}</div>}
          {others.map(row)}
          {!lib.loaded && <div className="picker-status">Loading playlists…</div>}
          {lib.loaded && savedIn.length + others.length === 0 && <div className="picker-status">No matching playlists.</div>}
        </div>
        <div className="picker-foot">
          <span className="muted small">{changeCount ? `${changeCount} change${changeCount === 1 ? "" : "s"}` : ""}</span>
          <button className="btn small-btn" onClick={close} disabled={saving}>
            Cancel
          </button>
          <button className="btn btn-primary small-btn" onClick={() => void done()} disabled={saving}>
            {saving ? "Saving…" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
}

function countContaining(tracks: Resource[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tracks) for (const pid of playlistsContaining(t).keys()) counts.set(pid, (counts.get(pid) ?? 0) + 1);
  return counts;
}

function Check({ on, busy, partial }: { on: boolean; busy?: boolean; partial?: boolean }) {
  if (partial && !busy) {
    return (
      <span className="pick-check on partial" aria-hidden>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round">
          <path d="M6 12h12" />
        </svg>
      </span>
    );
  }
  return (
    <span className={`pick-check ${on ? "on" : ""} ${busy ? "busy" : ""}`} aria-hidden>
      {on && !busy && (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
      )}
    </span>
  );
}

function list(names: string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}
