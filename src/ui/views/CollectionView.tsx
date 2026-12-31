import { useEffect, useMemo, useRef, useState } from "react";
import type { Resource } from "../musickit/types";
import { artworkUrl, formatTotal, isPlayable } from "../lib/queue";
import { filterTracks } from "../lib/ids";
import { DEFAULT_SORT, SORT_OPTIONS, defaultDir, displayMoveToUnderlying, sortAvailable, sortTracks, type SortKey, type SortState } from "../lib/sort";
import { useCollection } from "../state/collections";
import { addToLibrary, inLibrary, libraryIdFor, removeContainerFromLibrary } from "../musickit/catalog";
import { confirmDialog } from "../components/Modal";
import { isLibraryId } from "../musickit/library";
import { albumPopularity } from "../musickit/popularity";
import { api, storefront } from "../musickit/bridge";
import { useAsync } from "../lib/hooks";
import { canEdit, loadPlaylists, reorderPlaylist, undoReorder } from "../state/membership";
import { notify } from "../state/player";
import { playTracks, shufflePlay, sourceStore } from "../state/player";
import { Select } from "../components/Select";
import { navigate, setRouteTitle } from "../state/router";
import { loadSetting, saveSetting, useStoreSelector } from "../state/store";
import { Artwork } from "../components/Artwork";
import { TrackList } from "../components/TrackList";
import { openPlaylistPicker } from "../components/PlaylistPicker";
import { CheckCircle, Close, Play, PlaylistAdd, PlusCircle, Refresh, Search, Shuffle, Trash } from "../components/icons";
import { canDeletePlaylist, confirmDeletePlaylist } from "../components/playlistActions";
import { openCleanup } from "../components/CleanupReview";
import { cleanupStore, countIssues } from "../state/cleanup";
import { ErrorState, Loading } from "./common";
import { hideTip, showTip } from "../lib/marquee";

const nf = new Intl.NumberFormat();

/** Playlist and album pages share one layout. */
/** Ctrl+F on a playlist page focuses its search box (see index.tsx). */
export const FIND_EVENT = "orchard:find-in-page";

export function CollectionView({ kind, id, highlight }: { kind: "playlist" | "album"; id: string; highlight?: string }) {
  const col = useCollection(kind, id);
  const isPlaylist = kind === "playlist";

  // Sorting (playlists only), remembered per playlist like Apple Music does.
  const [sort, setSortState] = useState<SortState>(() =>
    isPlaylist ? loadSetting(`sort.${id}`, DEFAULT_SORT) : DEFAULT_SORT
  );
  const setSort = (next: SortState) => {
    setSortState(next);
    saveSetting(`sort.${id}`, next);
  };
  const onHeaderSort = (key: SortKey) =>
    setSort(sort.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: defaultDir(key) });

  useEffect(() => setRouteTitle({ name: kind, id } as const, col.meta?.attributes?.name), [kind, id, col.meta]);

  const [onlyUnavailable, setOnlyUnavailable] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onFind = (e: Event) => {
      e.preventDefault(); // tells the shortcut handler we took it
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener(FIND_EVENT, onFind);
    return () => window.removeEventListener(FIND_EVENT, onFind);
  }, []);

  // Albums: Apple's "popular" dots.
  const [popular, setPopular] = useState<Set<string> | undefined>(undefined);
  const tracksReady = !isPlaylist && col.complete && col.tracks.length > 0 && !!col.meta;
  useEffect(() => {
    if (!tracksReady || !col.meta) return;
    let alive = true;
    void albumPopularity(col.meta, col.tracks).then((p) => alive && setPopular(p));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracksReady, id]);

  const sorted = useMemo(() => (isPlaylist ? sortTracks(col.tracks, sort) : col.tracks), [col.tracks, sort, isPlaylist]);
  const unavailable = useMemo(() => sorted.filter((t) => !isPlayable(t)), [sorted]);
  const base = onlyUnavailable && unavailable.length ? unavailable : sorted;
  const shown = useMemo(() => filterTracks(base, query), [base, query]);
  const filtered = shown !== sorted;

  // Drag to reorder: your own playlists, in Playlist Order, with no search/filter.
  const canReorder = isPlaylist && sort.key === "playlist" && !filtered && col.complete && !!col.meta && canEdit(col.meta);
  const reorderChain = useRef(Promise.resolve());
  const onReorder = (from: number[], to: number) => {
    const n = sorted.length;
    const m = displayMoveToUnderlying(n, from, to, sort.dir === "desc");
    const count = from.length;
    reorderChain.current = reorderChain.current.then(async () => {
      try {
        await reorderPlaylist(id, m.from, m.to);
        notify(`Moved ${count === 1 ? "1 song" : `${count} songs`} · Ctrl+Z to undo`, 3500);
      } catch (err) {
        const status = (err as { status?: number }).status;
        notify(
          status === 403 || status === 404 || status === 405
            ? "Apple Music didn't accept the new order for this playlist."
            : `Couldn't move: ${err instanceof Error ? err.message : String(err)}`,
          8000
        );
      }
    });
  };

  useEffect(() => {
    if (!isPlaylist) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      const el = e.composedPath()[0] as HTMLElement | undefined;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      e.preventDefault();
      reorderChain.current = reorderChain.current.then(async () => {
        try {
          if (await undoReorder(id)) notify("Move undone", 2500);
        } catch (err) {
          notify(`Couldn't undo: ${err instanceof Error ? err.message : String(err)}`, 8000);
        }
      });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [id, isPlaylist]);

  if (col.error && !col.tracks.length) return <ErrorState error={col.error} onRetry={col.refresh} />;
  if (!col.meta && !col.tracks.length) return <Loading />;

  const meta = col.meta ?? { id, type: kind };
  // A load that failed partway: say so, never pass the partial list off as the whole playlist.
  const stopped = !col.complete && !!col.error;
  const stopReason = stopped ? (col.error instanceof Error ? col.error.message : String(col.error)).replace(/: \/v1\/.*$/, "") : "";
  const loadingLabel = !col.complete
    ? stopped
      ? `Only ${nf.format(col.loaded)}${col.total ? ` of ${nf.format(col.total)}` : ""} songs loaded (${stopReason}).`
      : `Loading songs… ${nf.format(col.loaded)}${col.total ? ` of ${nf.format(col.total)}` : ""}`
    : null;

  return (
    <div className="page">
      <CollectionHeader
        meta={meta}
        tracks={col.tracks}
        playOrder={sorted}
        kind={kind}
        complete={col.complete}
        loadingLabel={loadingLabel}
        unavailableCount={unavailable.length}
        onShowUnavailable={() => setOnlyUnavailable((v) => !v)}
        showingUnavailable={onlyUnavailable}
      />

      <div className="list-toolbar">
        <label className="find">
          <Search size={14} />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder={`Search in ${isPlaylist ? "playlist" : "album"}`}
            spellCheck={false}
          />
          {query && (
            <button className="find-clear" onClick={() => setQuery("")} aria-label="Clear search">
              <Close size={12} />
            </button>
          )}
        </label>
        <div className="list-status">
          {query && (
            <span className="muted">
              {nf.format(shown.length)} match{shown.length === 1 ? "" : "es"}
              {onlyUnavailable ? " · " : ""}
            </span>
          )}
          {onlyUnavailable && unavailable.length > 0 ? (
            <span
              className="list-status-msg"
              onMouseEnter={(e) => {
                const el = e.currentTarget;
                if (el.scrollWidth > el.clientWidth + 1 || el.parentElement!.scrollWidth > el.parentElement!.clientWidth + 1)
                  showTip(el, (el.textContent ?? "").replace(/\s*Show all$/, ""));
              }}
              onMouseLeave={hideTip}
            >
              Showing {nf.format(unavailable.length)} unavailable song{unavailable.length === 1 ? "" : "s"}. Apple has
              removed these or they aren't available in your region.{" "}
              <button className="link accent" onClick={() => setOnlyUnavailable(false)}>
                Show all
              </button>
            </span>
          ) : col.error && col.complete ? (
            <span className="list-status-msg">
              Couldn't check Apple Music for changes ({(col.error instanceof Error ? col.error.message : String(col.error)).replace(/: \/v1\/.*$/, "")}).{" "}
              <button className="link accent" onClick={col.refresh}>
                Try again
              </button>
            </span>
          ) : col.refreshing && col.complete ? (
            <span className="muted" title="Checking Apple Music for changes to this playlist">Updating…</span>
          ) : stopped ? (
            <span className="list-status-msg">
              {loadingLabel}{" "}
              <button className="link accent" onClick={col.refresh}>
                Try again
              </button>
            </span>
          ) : loadingLabel ? (
            <span className="muted">{loadingLabel}</span>
          ) : null}
        </div>
        {isPlaylist && (
          <div className="sort-controls">
            <span className="muted small sort-label">Sort</span>
            <Select
              size="sm"
              ariaLabel="Sort by"
              value={sort.key}
              options={SORT_OPTIONS.map((o) => ({ value: o.key, label: o.label, disabled: !sortAvailable(col.tracks, o.key) }))}
              onChange={(key) => setSort({ key, dir: defaultDir(key) })}
            />
            <Select
              size="sm"
              ariaLabel="Sort direction"
              value={sort.dir}
              options={(() => {
                const o = SORT_OPTIONS.find((x) => x.key === sort.key)!;
                return [
                  { value: "asc" as const, label: o.asc },
                  { value: "desc" as const, label: o.desc },
                ];
              })()}
              onChange={(dir) => setSort({ ...sort, dir })}
            />
            <button className="icon-btn" onClick={col.refresh} title="Reload from Apple Music" aria-label="Reload">
              <Refresh size={15} />
            </button>
          </div>
        )}
      </div>

      {col.complete && col.tracks.length === 0 ? (
        <div className="empty">This {kind} is empty.</div>
      ) : query && shown.length === 0 ? (
        <div className="empty">No songs match “{query}”.</div>
      ) : (
        <TrackList
          tracks={shown}
          variant={isPlaylist ? "default" : "album"}
          showAlbum={isPlaylist}
          sort={isPlaylist ? sort : undefined}
          onSort={isPlaylist ? onHeaderSort : undefined}
          playlist={isPlaylist ? col.meta : undefined}
          highlightId={highlight}
          onReorder={canReorder ? onReorder : undefined}
          popular={popular}
          // Play what you're looking at: the sorted list, or just the search matches.
          onPlay={(index) =>
            void playTracks(filtered ? shown : sorted, index, {
              context: kind,
              source: id,
              // Starting an album (not already playing it): in order, like Apple Music.
              // Within the album you're already playing, keep whatever shuffle is set to.
              ...(kind === "album" && sourceStore.get().id !== id ? { shuffle: false } : {}),
            })
          }
        />
      )}
      {!isPlaylist && col.complete && col.meta && (
        <AlbumFooter
          meta={col.meta}
          count={col.tracks.length}
          totalMs={col.tracks.reduce((s, t) => s + (t.attributes?.durationInMillis ?? 0), 0)}
        />
      )}
    </div>
  );
}

function CollectionHeader({
  meta,
  tracks,
  playOrder,
  kind,
  complete,
  loadingLabel,
  unavailableCount,
  onShowUnavailable,
  showingUnavailable,
}: {
  meta: Resource;
  tracks: Resource[];
  playOrder: Resource[];
  kind: string;
  complete: boolean;
  loadingLabel: string | null;
  unavailableCount: number;
  onShowUnavailable: () => void;
  showingUnavailable: boolean;
}) {
  const a = meta.attributes ?? {};
  const toReview = useStoreSelector(cleanupStore, (s) => countIssues(s.issues[meta.id]));
  const totalMs = useMemo(() => tracks.reduce((sum, t) => sum + (t.attributes?.durationInMillis ?? 0), 0), [tracks]);
  const artistRel = meta.relationships?.artists?.data?.[0];
  const desc = a.description?.standard ?? a.description?.short ?? a.editorialNotes?.short;
  const bg = a.artwork?.bgColor ? `#${a.artwork.bgColor}` : undefined;
  const year = a.releaseDate?.slice(0, 4);
  const heroImg = artworkUrl(a.artwork?.url, 300);
  const traits = useAudioTraits(kind === "album" ? meta : null);
  const count = complete ? tracks.length : undefined;
  const metaText = [a.genreNames?.[0], year, count !== undefined ? `${nf.format(count)} song${count === 1 ? "" : "s"}` : null, complete && totalMs ? formatTotal(totalMs) : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <header
      className={`hero ${heroImg ? "has-image" : ""}`}
      style={{ ...(bg ? { "--hero": bg } : {}), ...(heroImg ? { "--hero-img": `url("${heroImg}")` } : {}) } as React.CSSProperties}
    >
      <Artwork template={a.artwork?.url} size={232} seed={a.name} className="hero-art" />
      <div className="hero-info">
        <div className="eyebrow">{kind === "album" ? "Album" : "Playlist"}</div>
        <h1 className="hero-title">{a.name}</h1>
        <div className="hero-sub">
          {artistRel ? (
            <button className="link" onClick={() => navigate({ name: "artist", id: artistRel.id })}>
              {a.artistName}
            </button>
          ) : (
            a.artistName ?? a.curatorName
          )}
        </div>
        <div className="hero-meta">
          {metaText.split(" · ").filter(Boolean).map((part, i) => (
            <span key={i} className="meta-chip">
              {part}
            </span>
          ))}
          {traits.map((t) => (
            <span key={t.id} className={`meta-chip trait ${t.id}`} title={`${t.label} is available for this album in Apple's own Music apps. Web players like Orchard get 256 kbps AAC.`}>
              {t.label}
            </span>
          ))}
          {complete && unavailableCount > 0 && (
            <>
              <button
                className={`unavailable-btn ${showingUnavailable ? "on" : ""}`}
                onClick={onShowUnavailable}
                title={showingUnavailable ? "Show all songs" : "Show only unavailable songs"}
              >
                {nf.format(unavailableCount)} unavailable
              </button>
            </>
          )}
          {complete && kind === "playlist" && toReview > 0 && (
            <button className="unavailable-btn" onClick={() => openCleanup(meta)} title="Duplicate, unavailable or often skipped songs in this playlist. Nothing changes unless you choose it.">
              {nf.format(toReview)} to review
            </button>
          )}
        </div>
        {desc && <p className="hero-desc" dangerouslySetInnerHTML={{ __html: sanitize(desc) }} />}
        <div className="hero-actions">
          <button
            className="btn btn-primary"
            onClick={() => void playTracks(playOrder, 0, { shuffle: false, context: kind as "album" | "playlist", source: meta?.id })}
            disabled={!complete || !tracks.length}
            title={complete ? undefined : loadingLabel ?? undefined}
          >
            <Play size={15} /> Play
          </button>
          <button className="btn" onClick={() => void shufflePlay(tracks, kind as "album" | "playlist", meta?.id)} disabled={!complete || !tracks.length}>
            <Shuffle size={15} /> <span className="btn-label">Shuffle</span>
          </button>
          <button
            className="btn collapsible"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openPlaylistPicker(playOrder.filter(isPlayable), { x: r.left, y: r.bottom + 6 });
            }}
            disabled={!complete || !tracks.some(isPlayable)}
            title={`Add every song in this ${kind} to a playlist`}
          >
            <PlaylistAdd size={16} /> <span className="btn-label">Add to Playlist</span>
          </button>
          {(!isLibraryId(meta.id) || kind === "album") && <LibraryButton meta={meta} kind={kind} />}
          {kind === "playlist" && canDeletePlaylist(meta) && (
            <button className="btn btn-icon btn-delete" onClick={() => void confirmDeletePlaylist(meta)} title="Delete playlist" aria-label="Delete playlist">
              <Trash size={16} />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

/**
 * "+ Add to Library" / "✓ In Library" for albums and catalog playlists.
 * Clicking "In Library" (it turns into "Remove") takes it back out.
 */
function LibraryButton({ meta, kind }: { meta: Resource; kind: string }) {
  const isLib = isLibraryId(meta.id);
  const type = kind === "album" ? "albums" : "playlists";
  const [added, setAdded] = useState<boolean | null>(() => (isLib ? true : inLibrary(meta)));
  const [busy, setBusy] = useState<"" | "adding" | "removing">("");
  useEffect(() => setAdded(isLib ? true : inLibrary(meta)), [meta, isLib]);
  const name = meta.attributes?.name ?? `this ${kind}`;
  const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Remove from Library?`,
      message:
        kind === "album" ? (
          <>“{name}” and its songs will be removed from your library. Apple Music may also take those songs out of your playlists.</>
        ) : (
          <>“{name}” will be removed from your library.</>
        ),
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    setBusy("removing");
    try {
      const libId = isLib ? meta.id : await libraryIdFor(type, meta);
      if (!libId) throw new Error("Apple didn't say which library item this is. Try again in a minute.");
      await removeContainerFromLibrary(type, libId);
      setAdded(false);
      notify(`Removed “${name}” from your library`, 3000);
      if (kind === "playlist") void loadPlaylists().catch(() => {}); // a failure shows in the sidebar
      // A library album page has nothing left to show: switch to the Apple Music version.
      const catalogId = meta.attributes?.playParams?.catalogId;
      if (isLib) navigate(catalogId ? { name: "album", id: catalogId } : { name: "albums" }, { replace: true });
    } catch (err) {
      notify(`Couldn't remove from library: ${errText(err)}`, 8000);
    } finally {
      setBusy("");
    }
  };

  const add = async () => {
    setBusy("adding");
    try {
      await addToLibrary(type, [meta.id]);
      setAdded(true);
      notify(`Added “${name}” to your library`, 2500);
      if (kind === "playlist") void loadPlaylists().catch(() => {}); // a failure shows in the sidebar
    } catch (err) {
      notify(`Couldn't add to library: ${errText(err)}`, 6000);
    } finally {
      setBusy("");
    }
  };

  if (added) {
    return (
      <button className="btn collapsible in-library" disabled={!!busy} onClick={() => void remove()} title="In your library · click to remove">
        <CheckCircle size={15} />
        <span className="btn-label">
          {busy === "removing" ? (
            "Removing…"
          ) : (
            <>
              <span className="when-idle">In Library</span>
              <span className="when-hover">Remove</span>
            </>
          )}
        </span>
      </button>
    );
  }
  return (
    <button className="btn collapsible" disabled={!!busy} onClick={() => void add()} title="Add to your library">
      <PlusCircle size={15} /> <span className="btn-label">{busy === "adding" ? "Adding…" : "Add to Library"}</span>
    </button>
  );
}

/** Release info under an album's track list. */
function AlbumFooter({ meta, count, totalMs }: { meta: Resource; count: number; totalMs: number }) {
  const a = meta.attributes ?? {};
  const date = a.releaseDate ? new Date(a.releaseDate + "T12:00:00").toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : null;
  return (
    <footer className="album-foot">
      {date && <div>{date}</div>}
      <div>
        {count} song{count === 1 ? "" : "s"}
        {totalMs ? `, ${formatTotal(totalMs)}` : ""}
      </div>
      {a.recordLabel && <div>{a.recordLabel}</div>}
      {a.copyright && <div className="muted">{a.copyright}</div>}
    </footer>
  );
}

/** Apple descriptions contain light HTML (<br>, <i>); keep only that. */
function sanitize(html: string): string {
  return html.replace(/<(?!\/?(br|i|b|em|strong)\b)[^>]*>/gi, "").replace(/\son\w+="[^"]*"/gi, "");
}

// --- "Lossless / Dolby Atmos available" badges ---------------------------------------------

const TRAIT_LABELS: [string, string][] = [
  ["atmos", "Dolby Atmos"],
  ["hi-res-lossless", "Hi-Res Lossless"],
  ["lossless", "Lossless"],
];

function useAudioTraits(meta: Resource | null): { id: string; label: string }[] {
  const { data } = useAsync(async () => {
    if (!meta) return [] as string[];
    try {
      let catalogId = isLibraryId(meta.id) ? undefined : meta.id;
      if (!catalogId) {
        const page = await api(`/v1/me/library/albums/${meta.id}/catalog`);
        catalogId = page.data?.[0]?.id;
      }
      if (!catalogId) return [];
      const page = await api(`/v1/catalog/${storefront()}/albums/${catalogId}`, { extend: "audioTraits" });
      return ((page.data?.[0]?.attributes as { audioTraits?: string[] } | undefined)?.audioTraits ?? []) as string[];
    } catch {
      return [];
    }
  }, [meta?.id]);
  const traits = data ?? [];
  const out = TRAIT_LABELS.filter(([id]) => traits.includes(id)).map(([id, label]) => ({ id, label }));
  // "Hi-Res Lossless" implies lossless; show the better one only.
  return out.some((t) => t.id === "hi-res-lossless") ? out.filter((t) => t.id !== "lossless") : out;
}
