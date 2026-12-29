/**
 * Full-window "Now Playing" view and the compact mini player.
 */
import { useEffect } from "react";
import { artworkUrlSized } from "../lib/queue";
import { next, playerStore, previous, timeStore, togglePlay } from "../state/player";
import { useLocalArtFor } from "../state/local";
import { useStore, useStoreSelector } from "../state/store";
import { setFullPlayer, setMiniPlayer } from "../state/ui";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { LyricsExtras, LyricsView, useNowPlayingLyrics } from "./Lyrics";
import { NowCard, SeekRow, SongActions, Transport, VolumeControl } from "./PlayerBar";
import { Collapse, Expand, Next, Pause, Play, Prev } from "./icons";

export function FullPlayer() {
  const nowPlaying = useStoreSelector(playerStore, (s) => s.nowPlaying);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setFullPlayer(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const lyrics = useNowPlayingLyrics();
  const withLyrics = lyrics.status === "ok";
  // Songs from your own files (local, or imported to Apple Music without
  // artwork) use the cover from the file on disk.
  const localArt = useLocalArtFor(nowPlaying?.title, nowPlaying?.artist, 1000);
  const bg = nowPlaying?.artwork ? artworkUrlSized(nowPlaying.artwork, 600, 600) : localArt;
  return (
    <div className="full-player">
      <div className="full-bg" style={bg ? { backgroundImage: `url(${bg})` } : undefined} />
      <div className="full-drag" />
      <button className="icon-btn full-close" onClick={() => setFullPlayer(false)} title="Exit full screen (Esc)" aria-label="Exit full screen">
        <Collapse size={18} />
      </button>
      <div className={`full-inner ${withLyrics ? "with-lyrics" : ""}`}>
        <div className="full-left">
          <div className="full-art">
            <Artwork template={nowPlaying?.artwork} size={520} seed={nowPlaying?.title} fallbackSrc={localArt} steady />
          </div>
          <div className="full-info">
            <NowCard large />
            <div className="full-actions">
              <SongActions />
            </div>
            <SeekRow />
            <Transport big />
            <VolumeControl />
          </div>
        </div>
        {withLyrics && (
          <div className="full-lyrics">
            <LyricsExtras lyrics={lyrics.lyrics} />
            <LyricsView big state={lyrics} />
          </div>
        )}
      </div>
    </div>
  );
}

export function MiniPlayer() {
  const { nowPlaying, isPlaying } = useStoreSelector(playerStore, (s) => ({ nowPlaying: s.nowPlaying, isPlaying: s.isPlaying }));
  const localArt = useLocalArtFor(nowPlaying?.title, nowPlaying?.artist, 160);
  return (
    <div className="mini">
      <div className="mini-drag" />
      <div className="mini-body">
        <Artwork template={nowPlaying?.artwork} size={64} seed={nowPlaying?.title} className="mini-art" fallbackSrc={localArt} steady />
        <div className="mini-main">
          <div className="mini-text">
            <div className="mini-title">
              <Marquee>{nowPlaying?.title ?? "Not playing"}</Marquee>
            </div>
            <div className="mini-sub">
              <Marquee>{nowPlaying ? [nowPlaying.artist, nowPlaying.album].filter(Boolean).join(" — ") : ""}</Marquee>
            </div>
          </div>
          <div className="mini-controls">
            <button className="icon-btn" onClick={() => void previous()} aria-label="Previous">
              <Prev size={17} />
            </button>
            <button className="play-btn small" onClick={() => void togglePlay()} aria-label={isPlaying ? "Pause" : "Play"}>
              {isPlaying ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <button className="icon-btn" onClick={() => void next()} aria-label="Next">
              <Next size={17} />
            </button>
            <span className="mini-spacer" />
            <button className="icon-btn" onClick={() => setMiniPlayer(false)} title="Back to full window" aria-label="Exit mini player">
              <Expand size={16} />
            </button>
          </div>
        </div>
      </div>
      <MiniProgress />
    </div>
  );
}

function MiniProgress() {
  const { time, duration } = useStore(timeStore);
  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
  return (
    <div className="mini-progress">
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}
