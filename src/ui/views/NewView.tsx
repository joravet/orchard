/**
 * "New": releases from artists you actually listen to (from your primary
 * playlist), plus what's charting on Apple Music.
 */
import { useEffect, useMemo, useState } from "react";
import { useCollection } from "../state/collections";
import { buildDiscover, discoverStore, dismissPick, loadDiscover, removePick, type DiscoverPick } from "../state/discover";
import { addToList } from "../state/listenlist";
import { getCatalogArtist } from "../musickit/catalog";
import { navigate } from "../state/router";
import { Artwork } from "../components/Artwork";
import { notify, playTracks } from "../state/player";
import { openPlaylistPicker } from "../components/PlaylistPicker";
import { PlaylistSelect } from "../components/PlaylistSelect";
import { Select } from "../components/Select";
import { topCharts } from "../musickit/catalog";
import type { Resource } from "../musickit/types";
import { useAsync } from "../lib/hooks";
import { canEdit, libraryStore } from "../state/membership";
import {
  addedCount,
  dismissReleases,
  indexPlaylist,
  markReleasesSeen,
  MAX_KEEP,
  releaseSongs,
  releasesStore,
  restoreRelease,
  runReleaseScan,
  setReleaseConfig,
  type PlaylistIndex,
  type Release,
} from "../state/releases";
import { useStore } from "../state/store";
import { MediaCard, Shelf } from "../components/MediaCard";
import { Close, Play, PlusCircle, Refresh } from "../components/icons";
import { PageTitle } from "./common";
import { Switch } from "./SettingsView";

const EVERY = [2, 4, 8, 12, 24];
const everyLabel = (h: number) => (h === 24 ? "Once a day" : `Every ${h} hours`);

export function NewView() {
  const rel = useStore(releasesStore);
  // Seeing the page clears the "new" badge (after the current results show).
  useEffect(() => {
    return () => markReleasesSeen();
  }, []);

  return (
    <div className="page pad new-page">
      <PageTitle>New</PageTitle>
      <section className="section">
        <div className="section-head">
          <h2>From Your Artists</h2>
          {rel.config.playlistId && (
            <button className="btn small-btn" onClick={() => void runReleaseScan({ manual: true })} disabled={rel.running}>
              <Refresh size={14} /> {rel.running ? "Checking…" : "Check now"}
            </button>
          )}
        </div>
        <ReleaseSettings />
        {rel.running && (
          <div className="scan-progress">
            <div className="muted small">
              {rel.progress.phase} {rel.progress.total ? `${rel.progress.done} / ${rel.progress.total}` : ""}
            </div>
            <div className="bar">
              <div style={{ width: rel.progress.total ? `${(rel.progress.done / rel.progress.total) * 100}%` : "8%" }} />
            </div>
          </div>
        )}
        {rel.config.playlistId && <ReleaseList playlistId={rel.config.playlistId} results={rel.results} dismissed={rel.dismissed} lastSeen={rel.lastSeen} />}
      </section>
      <DiscoverSection />
      <AppleNew />
    </div>
  );
}

function ReleaseSettings() {
  const { config, lastRun, artistCount } = useStore(releasesStore);
  const { playlists } = useStore(libraryStore);
  const [editing, setEditing] = useState(!config.playlistId);
  const options = playlists.filter(canEdit);
  const current = playlists.find((p) => p.id === config.playlistId);

  if (!editing && config.playlistId) {
    return (
      <div className="release-summary muted small">
        Watching artists with {config.minSongs}+ songs in <b>{current?.attributes?.name ?? "your playlist"}</b>
        {artistCount ? ` (${artistCount} artists)` : ""} · checks {everyLabel(config.everyHours).toLowerCase()}
        {lastRun ? ` · last checked ${new Date(lastRun).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""} ·{" "}
        <button className="link accent" onClick={() => setEditing(true)}>
          Change
        </button>
      </div>
    );
  }

  return (
    <div className="release-setup">
      <p className="muted">
        Pick your main playlist. While Orchard is open (or in the tray), it checks every artist with enough songs in it
        and lists anything new they're on.
      </p>
      <div className="release-form">
        <div className="field">
          <span>Playlist</span>
          <PlaylistSelect playlists={options} value={config.playlistId} onChange={(p) => setReleaseConfig({ playlistId: p.id })} />
        </div>
        <label className="field">
          <span>Artists with at least</span>
          <input
            type="number"
            min={1}
            max={100}
            value={config.minSongs}
            onChange={(e) => setReleaseConfig({ minSongs: Math.max(1, Number(e.target.value) || 1) })}
          />
          <span>songs</span>
        </label>
        <div className="field">
          <span>Check</span>
          <Select ariaLabel="How often to check" value={config.everyHours} options={EVERY.map((h) => ({ value: h, label: everyLabel(h) }))} onChange={(everyHours) => setReleaseConfig({ everyHours })} />
        </div>
        <div className="field">
          <span>Include guest features</span>
          <Switch on={config.guests} onChange={(guests) => setReleaseConfig({ guests })} label="Include guest features" />
        </div>
        <button
          className="btn btn-primary small-btn"
          disabled={!config.playlistId}
          onClick={() => {
            setEditing(false);
            void runReleaseScan({ manual: true });
          }}
        >
          Save & check now
        </button>
      </div>
    </div>
  );
}

function weekLabel(releaseDate: string): string {
  const d = new Date(releaseDate + "T12:00:00");
  const days = (Date.now() - d.getTime()) / 86_400_000;
  if (days < 7) return "Released this week";
  if (days < 14) return "Last week";
  const sunday = new Date(d.getTime() - d.getDay() * 86_400_000);
  return `Week of ${sunday.toLocaleDateString(undefined, { month: "short", day: "numeric", year: sunday.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })}`;
}

function ReleaseList({ playlistId, results, dismissed, lastSeen }: { playlistId: string; results: Release[]; dismissed: Release[]; lastSeen: number }) {
  const primary = useCollection("playlist", playlistId);
  const index = useMemo(() => (primary.complete ? indexPlaylist(primary.tracks) : null), [primary.complete, primary.tracks]);
  const [showRemoved, setShowRemoved] = useState(false);

  const groups = useMemo(() => {
    const map = new Map<string, Release[]>();
    for (const r of results) {
      const k = weekLabel(r.releaseDate);
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(r);
    }
    return [...map.entries()];
  }, [results]);

  const fullyAdded = index ? results.filter((r) => r.tracks?.length && addedCount(r, index) === r.tracks.length) : [];
  const name = primary.meta?.attributes?.name ?? "your playlist";

  return (
    <>
      {results.length > 0 && (
        <div className="release-tools">
          <span className="muted small">
            {results.length} release{results.length === 1 ? "" : "s"} · they stay here until you remove them (×)
            {results.length >= MAX_KEEP ? ` · showing the newest ${MAX_KEEP}` : ""}
          </span>
          {fullyAdded.length > 0 && (
            <button
              className="btn small-btn"
              onClick={() => {
                void dismissReleases(fullyAdded.map((r) => r.id));
                notify(`Removed ${fullyAdded.length} release${fullyAdded.length === 1 ? "" : "s"} already in ${name}`, 3500);
              }}
              title={`Remove every release whose songs are all in ${name}`}
            >
              Remove {fullyAdded.length} already in {name}
            </button>
          )}
        </div>
      )}
      {!results.length && <div className="empty small">Nothing yet. New releases from your artists will show up here after the next check.</div>}
      {groups.map(([label, items]) => (
        <div key={label} className="release-group">
          <h3 className="release-week">{label}</h3>
          <div className="grid">
            {items.map((r) => (
              <ReleaseCard key={r.id} r={r} isNew={r.foundAt > lastSeen} index={index} playlistName={name} />
            ))}
          </div>
        </div>
      ))}
      {dismissed.length > 0 && (
        <div className="release-removed">
          <button className="link muted small" onClick={() => setShowRemoved((v) => !v)}>
            {showRemoved ? "Hide" : "Show"} removed ({dismissed.length})
          </button>
          {showRemoved && (
            <div className="removed-list">
              {dismissed.slice(0, 200).map((r) => (
                <div key={r.id} className="removed-row">
                  <span className="removed-name">
                    {r.name} <span className="muted">· {r.artistName}</span>
                  </span>
                  <button className="btn small-btn" onClick={() => void restoreRelease(r.id)}>
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function ReleaseCard({ r, isNew, index, playlistName }: { r: Release; isNew: boolean; index: PlaylistIndex | null; playlistName: string }) {
  const n = index ? addedCount(r, index) : null;
  const total = r.tracks?.length ?? 0;
  const status = n === null || !total ? null : n === total ? "added" : n > 0 ? "partial" : null;
  const kind = r.isSong ? "Song" : r.isSingle ? "Single" : r.trackCount && r.trackCount < 7 ? "EP" : "Album";
  const date = new Date(r.releaseDate + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

  const songs = async () => {
    try {
      return await releaseSongs(r);
    } catch (err) {
      notify(`Couldn't load “${r.name}”: ${err instanceof Error ? err.message : String(err)}`, 6000);
      return [];
    }
  };

  return (
    <div className={`release-card ${isNew ? "is-new" : ""} ${status ? `is-${status}` : ""}`}>
      <MediaCard item={toResource(r)} subtitle={`${r.artistName} · ${kind} · ${date}`} />
      <div className="release-actions">
        <button
          className="rel-btn"
          title="Add to a playlist"
          aria-label="Add to a playlist"
          onClick={async (e) => {
            const at = e.currentTarget.getBoundingClientRect();
            const list = await songs();
            if (list.length) openPlaylistPicker(list, { x: at.left, y: at.bottom + 6 });
          }}
        >
          <PlusCircle size={15} />
        </button>
        <button className="rel-btn" title="Remove from this list (it won't come back)" aria-label="Remove" onClick={() => void dismissReleases([r.id])}>
          <Close size={14} />
        </button>
      </div>
      {status && (
        <div className={`release-status ${status}`} title={`In ${playlistName}`}>
          {status === "added" ? `✓ In ${playlistName}` : `${n} of ${total} in ${playlistName}`}
        </div>
      )}
    </div>
  );
}

function toResource(r: Release): Resource {
  return {
    id: r.id,
    type: r.isSong ? "songs" : "albums",
    attributes: { ...(r.isSong ? { playParams: { id: r.id, kind: "song" } } : {}), name: r.name, artistName: r.artistName, releaseDate: r.releaseDate, artwork: r.artwork ? { url: r.artwork } : undefined, isSingle: r.isSingle },
  };
}

function AppleNew() {
  const { data } = useAsync(() => topCharts().catch(() => null), []);
  if (!data) return null;
  return (
    <>
      <Shelf title="Top Albums on Apple Music" items={data.albums} />
      <Shelf title="Top Songs" items={data.songs} />
      <Shelf title="Top Playlists" items={data.playlists} />
    </>
  );
}

// --- Discover -----------------------------------------------------------------------------

function DiscoverSection() {
  const d = useStore(discoverStore);
  const [all, setAll] = useState(false);
  useEffect(() => void loadDiscover(), []);
  const shown = all ? d.picks : d.picks.slice(0, 12);
  return (
    <section className="section discover">
      <div className="section-head">
        <h2>Discover</h2>
        <button className="btn small-btn" onClick={() => void buildDiscover()} disabled={d.running}>
          <Refresh size={14} /> {d.running ? `Finding… ${d.progress.total ? `${d.progress.done}/${d.progress.total}` : ""}` : "Refresh"}
        </button>
      </div>
      <p className="muted small discover-sub">
        Artists you don't have yet, picked from the ones you play most{d.usedLastfm ? " (Apple Music + Last.fm similar artists)" : " (Apple Music's similar artists; add a Last.fm key in Settings for sharper picks)"}.
        Save the good ones to your Listen List.
      </p>
      {d.error && <div className="empty small">{d.error}</div>}
      {!d.picks.length && d.running && <div className="empty small">Looking at your favorite artists…</div>}
      {!d.picks.length && !d.running && !d.error && d.builtAt > 0 && <div className="empty small">No new suggestions right now. Try Refresh after adding more music.</div>}
      <div className="discover-grid">
        {shown.map((p) => (
          <DiscoverCard key={p.key} p={p} />
        ))}
      </div>
      {d.picks.length > 12 && (
        <button className="link muted small" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${d.picks.length}`}
        </button>
      )}
    </section>
  );
}

function DiscoverCard({ p }: { p: DiscoverPick }) {
  const open = () => p.id && navigate({ name: "artist", id: p.id });
  const preview = async () => {
    if (!p.id) return;
    try {
      const page = await getCatalogArtist(p.id);
      const top = page.views["top-songs"] ?? [];
      if (top.length) await playTracks(top, 0, { shuffle: false, context: "artist" });
    } catch {
      notify(`Couldn't load ${p.name}.`);
    }
  };
  const because = p.because.slice(0, 2).join(" & ") + (p.because.length > 2 ? ` +${p.because.length - 2}` : "");
  return (
    <div className="discover-card">
      <button className="listen-art" onClick={open} title="Open artist">
        <Artwork template={p.artwork} size={120} seed={p.name} round />
        <span className="listen-play" onClick={(e) => (e.stopPropagation(), void preview())} title="Play top songs" role="button">
          <Play size={15} />
        </span>
      </button>
      <div className="listen-name" title={p.name}>
        {p.name}
      </div>
      <div className="listen-meta" title={`Because you like ${p.because.join(", ")}`}>
        {p.genre ? `${p.genre} · ` : ""}like {because}
      </div>
      <div className="discover-actions">
        <button
          className="btn small-btn"
          onClick={() => {
            addToList({ name: p.name, id: p.id, artwork: p.artwork, genre: p.genre, source: "discover", note: `Because you like ${p.because.slice(0, 3).join(", ")}` });
            removePick(p.key);
            notify(`Added ${p.name} to your Listen List`, 2000);
          }}
        >
          + Listen List
        </button>
        <button className="icon-btn tiny" title="Not interested" onClick={() => dismissPick(p.key)}>
          <Close size={13} />
        </button>
      </div>
    </div>
  );
}
