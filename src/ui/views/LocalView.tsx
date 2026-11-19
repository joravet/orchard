/**
 * Local Files: songs from folders on your PC, played by Orchard in their
 * original quality (FLAC/WAV stay lossless), plus "Import to Apple Music".
 */
import { useEffect, useMemo, useState } from "react";
import { filterTracks } from "../lib/ids";
import { formatTotal } from "../lib/queue";
import { addFolder, importToAppleMusic, loadLocal, localStore, pickAndImport, removeFolder, rescan, toResource } from "../state/local";
import { playTracks, shufflePlay } from "../state/player";
import { useStore } from "../state/store";
import { TrackList } from "../components/TrackList";
import { Close, Play, Refresh, Search, Shuffle } from "../components/icons";
import { PageTitle } from "./common";

const nf = new Intl.NumberFormat();

export function LocalView() {
  const st = useStore(localStore);
  const [query, setQuery] = useState("");
  useEffect(() => void loadLocal(), []);

  const all = useMemo(() => st.tracks.map(toResource), [st.tracks]);
  const shown = useMemo(() => filterTracks(all, query), [all, query]);
  const lossless = useMemo(() => st.tracks.filter((t) => t.lossless).length, [st.tracks]);
  const unplayable = useMemo(() => st.tracks.filter((t) => !t.playable).length, [st.tracks]);
  const totalMs = useMemo(() => st.tracks.reduce((s, t) => s + t.duration * 1000, 0), [st.tracks]);

  if (!st.available) {
    return (
      <div className="page pad">
        <PageTitle>Local Files</PageTitle>
        <div className="empty">Local files need the Orchard desktop app.</div>
      </div>
    );
  }

  return (
    <div className="page local-page">
      <div className="pad local-head">
        <PageTitle>Local Files</PageTitle>
        <div className="hero-meta">
          <span className="meta-chip">{nf.format(st.tracks.length)} songs</span>
          {totalMs > 0 && <span className="meta-chip">{formatTotal(totalMs)}</span>}
          {lossless > 0 && <span className="meta-chip lossless">{nf.format(lossless)} lossless</span>}
          {unplayable > 0 && (
            <span className="meta-chip" title="ALAC and AIFF files can't be decoded by Orchard's engine. Import them to Apple Music to play them there.">
              {nf.format(unplayable)} import-only
            </span>
          )}
        </div>
        <div className="hero-actions">
          <button className="btn btn-primary" disabled={!shown.length} onClick={() => void playTracks(shown, 0, { shuffle: false, context: "local" })}>
            <Play size={15} /> Play
          </button>
          <button className="btn" disabled={!shown.length} onClick={() => void shufflePlay(shown, "local")}>
            <Shuffle size={15} /> Shuffle
          </button>
          <button className="btn" onClick={() => void addFolder()}>
            + Add Folder
          </button>
          <button className="btn" onClick={() => void pickAndImport()} title="Copy songs into Apple Music's auto-add folder so they upload to your Apple Music library">
            Import Songs to Apple Music…
          </button>
        </div>
        {st.folders.length > 0 && (
          <div className="folder-chips">
            {st.folders.map((f) => (
              <span key={f} className="folder-chip" title={f}>
                {f.split(/[\\/]/).filter(Boolean).slice(-2).join(" › ")}
                <button onClick={() => void removeFolder(f)} aria-label={`Remove ${f}`} title="Remove folder (files stay on disk)">
                  <Close size={11} />
                </button>
              </span>
            ))}
            <button className="icon-btn tiny" onClick={() => void rescan()} title="Rescan folders" aria-label="Rescan">
              <Refresh size={13} />
            </button>
            {st.scanning && (
              <span className="muted small">
                Scanning… {st.progress.total ? `${nf.format(st.progress.done)} / ${nf.format(st.progress.total)}` : ""}
              </span>
            )}
          </div>
        )}
      </div>

      {st.folders.length === 0 ? (
        <div className="local-empty">
          <div className="local-drop">
            <h3>Add your music folders</h3>
            <p className="muted">
              Orchard plays them directly, in their original quality (FLAC and WAV stay lossless), with lyrics from .lrc files or LRCLIB. You can also drag
              folders or files anywhere onto Orchard.
            </p>
            <button className="btn btn-primary" onClick={() => void addFolder()}>
              + Add Folder
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="list-toolbar">
            <label className="find">
              <Search size={14} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search local files" spellCheck={false} />
              {query && (
                <button className="find-clear" onClick={() => setQuery("")} aria-label="Clear search">
                  <Close size={12} />
                </button>
              )}
            </label>
            <div className="list-status muted">{query ? `${nf.format(shown.length)} matches` : ""}</div>
            <div className="sort-controls">
              <button className="btn small-btn" disabled={!shown.length} onClick={() => void importToAppleMusic(shown.map((t) => t.href!).filter(Boolean))}>
                Import {query ? "matches" : "all"} to Apple Music
              </button>
            </div>
          </div>
          {shown.length ? (
            <TrackList tracks={shown} onPlay={(i) => void playTracks(shown, i, { context: "local" })} />
          ) : (
            <div className="empty">{st.scanning ? "Scanning your folders…" : query ? `No files match “${query}”.` : "No audio files found in these folders."}</div>
          )}
        </>
      )}
    </div>
  );
}
