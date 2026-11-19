/**
 * Cider-style floating player bar:
 *   [progress row: elapsed | seek bar | -remaining]
 *   [transport] [+ ☆ queue] [now playing card] [mini · volume · output · full]
 * Shared pieces (seek bar, transport, love, volume...) are reused by the
 * full-window and mini players.
 */
import { useEffect, useRef, useState } from "react";
import { lastfmLove } from "../state/lastfm";
import { getRating, setRating, type Rating } from "../musickit/edit";
import { PlaybackState, RepeatMode } from "../musickit/types";
import { formatTime } from "../lib/queue";
import {
  connectionStore,
  cycleRepeat,
  next,
  notify,
  nowPlayingResource,
  playerStore,
  previous,
  seek,
  setVolume,
  setSleepTimer,
  sleepStore,
  timeStore,
  togglePlay,
  toggleShuffle,
} from "../state/player";
import { audioStore, retryEngine } from "../state/audio";
import { outputStore, refreshDevices, setOutputDevice } from "../state/output";
import { useStore, useStoreSelector } from "../state/store";
import { setFullPlayer, setMiniPlayer } from "../state/ui";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { useLocalArtFor } from "../state/local";
import { openPlaylistPicker } from "./PlaylistPicker";
import { goToAlbum, goToArtist, goToSong, openTrackMenu } from "./trackMenu";
import {
  Expand,
  Explicit,
  MiniPlayerIcon,
  Next,
  Pause,
  Play,
  PlaylistAdd,
  Prev,
  Repeat,
  Shuffle,
  Speakers,
  Star,
  Volume,
  MoonIcon,
} from "./icons";
import { openContextMenu } from "./ContextMenu";

export function PlayerBar() {
  return (
    <footer className="player">
      <div className="pbar">
        <SeekRow />
        <div className="pbar-row">
          <div className="pbar-left">
            <Transport />
            <span className="pbar-divider" />
            <SongActions />
          </div>
          <NowCard />
          <div className="pbar-right">
            <ConnectionChip />
            <SleepButton />
            <button className="icon-btn" onClick={() => setMiniPlayer(true)} title="Mini player" aria-label="Mini player">
              <MiniPlayerIcon size={18} />
            </button>
            <VolumeControl />
            <OutputButton />
            <button className="icon-btn" onClick={() => setFullPlayer(true)} title="Full-screen player" aria-label="Full-screen player">
              <Expand size={18} />
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

export function Transport({ big }: { big?: boolean }) {
  const { isPlaying, shuffle, repeat, playbackState, busy } = useStoreSelector(playerStore, (s) => ({ isPlaying: s.isPlaying, shuffle: s.shuffle, repeat: s.repeat, playbackState: s.playbackState, busy: s.busy }));
  const loading = busy || playbackState === PlaybackState.loading || playbackState === PlaybackState.waiting;
  const s = big ? 1.35 : 1;
  return (
    <div className={`transport-buttons ${big ? "big" : ""}`}>
      <button className={`icon-btn ${shuffle ? "on" : ""}`} onClick={() => void toggleShuffle()} aria-label="Shuffle" title="Shuffle">
        <Shuffle size={17 * s} />
      </button>
      <button className="icon-btn" onClick={() => void previous()} aria-label="Previous" title="Previous">
        <Prev size={25 * s} />
      </button>
      <button className={`play-btn ${loading ? "is-loading" : ""}`} onClick={() => void togglePlay()} aria-label={isPlaying ? "Pause" : "Play"}>
        {isPlaying ? <Pause size={30 * s} /> : <Play size={30 * s} />}
      </button>
      <button className="icon-btn" onClick={() => void next()} aria-label="Next" title="Next">
        <Next size={25 * s} />
      </button>
      <button
        className={`icon-btn ${repeat !== RepeatMode.none ? "on" : ""}`}
        onClick={cycleRepeat}
        aria-label="Repeat"
        title={repeat === RepeatMode.one ? "Repeat one" : repeat === RepeatMode.all ? "Repeat all" : "Repeat off"}
      >
        <Repeat size={17 * s} one={repeat === RepeatMode.one} />
      </button>
    </div>
  );
}

export function SeekRow() {
  const t = useStore(timeStore);
  const nowPlaying = useStoreSelector(playerStore, (s) => s.nowPlaying);
  // Nothing loaded: 0:00, not a leftover time from Apple's page.
  const time = nowPlaying ? t.time : 0;
  const duration = nowPlaying ? t.duration : 0;
  const [drag, setDrag] = useState<number | null>(null);
  // After letting go, keep showing where you dropped it until playback has
  // actually moved there (seeking takes a moment), so it doesn't jump back.
  const [landing, setLanding] = useState<{ v: number; until: number } | null>(null);
  useEffect(() => {
    if (!landing) return;
    if (Math.abs(time - landing.v) < 1.5 || Date.now() > landing.until) setLanding(null);
  }, [time, landing]);
  useEffect(() => {
    if (!landing) return;
    const t = setTimeout(() => setLanding(null), Math.max(0, landing.until - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [landing]);
  const shown = drag ?? landing?.v ?? time;
  return (
    <div className="seek">
      <span className="time">{formatTime(shown)}</span>
      <Slider
        value={shown}
        max={duration || 1}
        onChange={(v) => setDrag(v)}
        onCommit={(v) => {
          setLanding({ v, until: Date.now() + 4000 });
          setDrag(null);
          void seek(v);
        }}
        label="Seek"
        thumb={false}
        hoverLine
        tip={duration ? (v) => formatTime(v) : undefined}
        className="seek-slider"
      />
      <span className="time">-{formatTime(Math.max(0, duration - shown))}</span>
    </div>
  );
}

/** + (add to playlist) and ☆ (love) for the current song. */
export function SongActions() {
  const nowPlaying = useStoreSelector(playerStore, (s) => s.nowPlaying);
  const [rating, setRatingState] = useState<Rating>(0);
  const id = nowPlaying?.id;

  useEffect(() => {
    setRatingState(0);
    const track = id ? nowPlayingResource() : undefined;
    if (!track) return;
    let alive = true;
    void getRating(track).then((r) => alive && setRatingState(r));
    return () => {
      alive = false;
    };
  }, [id]);

  const love = async () => {
    const track = nowPlayingResource();
    if (!track) return;
    const nextRating: Rating = rating === 1 ? 0 : 1;
    setRatingState(nextRating);
    try {
      await setRating(track, nextRating);
      lastfmLove(track.attributes?.artistName ?? "", track.attributes?.name ?? "", nextRating === 1);
    } catch (err) {
      setRatingState(rating);
      notify(`Couldn't update rating: ${err instanceof Error ? err.message : String(err)}`, 6000);
    }
  };

  return (
    <>
      <button
        className="icon-btn"
        disabled={!nowPlaying}
        onClick={(e) => {
          const track = nowPlayingResource();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          if (track) openPlaylistPicker(track, { x: r.left - 140, y: r.top - 470 });
        }}
        title="Add to playlist"
        aria-label="Add to playlist"
      >
        <PlaylistAdd size={18} />
      </button>
      <button className={`icon-btn ${rating === 1 ? "on" : ""}`} disabled={!nowPlaying} onClick={() => void love()} title={rating === 1 ? "Loved" : "Love"} aria-label="Love">
        <Star size={17} filled={rating === 1} />
      </button>
    </>
  );
}

/**
 * The audio engine (EQ, normalization, fades) switched itself off: a small tag
 * in the corner of the song card. Click it to turn the engine back on.
 */
function EngineOffBadge() {
  return (
    <button
      className="engine-badge"
      onClick={(e) => {
        e.stopPropagation();
        retryEngine();
      }}
      title="Orchard's audio engine turned itself off, so EQ, normalization and fades aren't active. Click to turn it back on (the page reloads; your queue is kept)."
    >
      EQ off
    </button>
  );
}

/** Shown while the connection to Apple Music is down and Orchard is waiting to resume. */
function ConnectionChip() {
  const { problem } = useStore(connectionStore);
  if (!problem) return null;
  return (
    <span className="net-chip" title="Lost the connection to Apple Music. The song resumes where it stopped once it's back (or press play to retry now).">
      <span className="spinner tiny" /> Reconnecting…
    </span>
  );
}

/** Artwork + title + "Album – Artist", all clickable. */
export function NowCard({ large }: { large?: boolean }) {
  const nowPlaying = useStoreSelector(playerStore, (s) => s.nowPlaying);
  const localArt = useLocalArtFor(nowPlaying?.title, nowPlaying?.artist, large ? 600 : 120);
  const engineOff = !!useStore(audioStore).reason && !large;
  if (!nowPlaying)
    return (
      <div className={`now-card empty ${large ? "large" : ""} ${engineOff ? "has-badge" : ""}`}>
        Not playing
        {engineOff && <EngineOffBadge />}
      </div>
    );
  const track = () => nowPlayingResource();
  return (
    <div
      className={`now-card ${large ? "large" : ""} ${engineOff ? "has-badge" : ""}`}
      onContextMenu={(e) => {
        const t = track();
        if (t) openTrackMenu(e, t);
      }}
    >
      <button className="now-art" onClick={() => setFullPlayer(true)} title="Open full-screen player">
        <Artwork template={nowPlaying.artwork} size={large ? 420 : 46} seed={nowPlaying.title} fallbackSrc={localArt} steady />
      </button>
      <div className="now-text">
        <div className="now-title">
          <button className="row-link" onClick={() => track() && void goToSong(track()!)}>
            <Marquee>{nowPlaying.title}</Marquee>
          </button>
          {nowPlaying.explicit && <Explicit />}
        </div>
        <div className="now-sub">
          {nowPlaying.album && (
            <button className="row-link" onClick={() => track() && void goToAlbum(track()!)}>
              <Marquee>{nowPlaying.album}</Marquee>
            </button>
          )}
          {nowPlaying.album && nowPlaying.artist && <span className="dash">–</span>}
          <button className="row-link" onClick={(e) => track() && void goToArtist(track()!, e)}>
            <Marquee>{nowPlaying.artist}</Marquee>
          </button>
        </div>
      </div>
      {engineOff && <EngineOffBadge />}
    </div>
  );
}

const pctTip = (v: number) => `${Math.round(v * 100)}%`;

export function VolumeControl() {
  const volume = useStoreSelector(playerStore, (s) => s.volume);
  const lastVolume = useRef(volume || 0.8);
  const ref = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState(false);

  const toggleMute = () => {
    if (volume > 0) {
      lastVolume.current = volume;
      setVolume(0);
    } else setVolume(lastVolume.current || 0.8);
  };

  // When the bar is too narrow for the inline slider, the button opens a
  // Cider-style slider over the now-playing card instead of muting.
  const onButton = () => {
    const inline = ref.current?.querySelector<HTMLElement>(".slider.volume");
    const hidden = !inline || getComputedStyle(inline).display === "none";
    if (hidden) setPop((v) => !v);
    else toggleMute();
  };

  useEffect(() => {
    if (!pop) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !e.composedPath().includes(ref.current)) setPop(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPop(false);
    const onResize = () => setPop(false);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
    };
  }, [pop]);

  const icon = <Volume size={18} level={volume === 0 ? 0 : volume < 0.5 ? 0.4 : 1} />;
  return (
    <div
      ref={ref}
      className={`volume-ctl ${pop ? "popped" : ""}`}
      onWheel={(e) => setVolume(volume + (e.deltaY < 0 ? 0.05 : -0.05))}
    >
      <button className="icon-btn" aria-label={volume === 0 ? "Unmute" : "Mute"} onClick={onButton}>
        {icon}
      </button>
      <Slider value={volume} max={1} onChange={setVolume} className="volume" label="Volume" tip={pctTip} />
      {pop && (
        <div className="volume-pop" role="dialog" aria-label="Volume">
          <span className="volume-pop-pct">{Math.round(volume * 100)}</span>
          <Slider value={volume} max={1} onChange={setVolume} className="volume-pop-slider" label="Volume" tip={pctTip} />
          <button className="icon-btn" aria-label={volume === 0 ? "Unmute" : "Mute"} onClick={toggleMute} title={volume === 0 ? "Unmute" : "Mute"}>
            {icon}
          </button>
        </div>
      )}
    </div>
  );
}

/** Pick the audio output (speakers / headphones). */
function OutputButton() {
  const { devices, deviceId } = useStore(outputStore);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    void refreshDevices();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.composedPath()[0] as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [open]);

  return (
    <div className="output" ref={ref}>
      <button className={`icon-btn ${deviceId !== "default" ? "on" : ""}`} onClick={() => setOpen((o) => !o)} title="Audio output" aria-label="Audio output">
        <Speakers size={18} />
      </button>
      {open && (
        <div className="output-menu">
          <div className="output-title">Play on</div>
          {devices.length === 0 && <div className="muted small pad-s">Looking for devices…</div>}
          {devices.map((d) => (
            <button
              key={d.id}
              className={`output-row ${d.id === deviceId ? "on" : ""}`}
              onClick={() => {
                setOutputDevice(d.id);
                setOpen(false);
              }}
            >
              <span className="output-dot" />
              <span className="output-label">{d.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Pointer-driven slider; `onCommit` fires on release (for seeking). */
export function Slider({
  value,
  max,
  onChange,
  onCommit,
  className = "",
  label,
  tip,
  thumb = true,
  hoverLine = false,
}: {
  value: number;
  max: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  className?: string;
  label: string;
  /** Show a bubble above the cursor (Cider-style) with this text for a value. */
  tip?: (v: number) => string;
  /** The round knob at the end of the fill. */
  thumb?: boolean;
  /** A thin line under the cursor while hovering (seek bar). */
  hoverLine?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const pct = Math.min(100, Math.max(0, (value / max) * 100));
  const [hover, setHover] = useState<{ x: number; v: number } | null>(null);
  const dragging = useRef(false);
  const frame = useRef(0);

  const track = (clientX: number, v?: number) => {
    if ((!tip && !hoverLine) || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const x = Math.min(rect.width, Math.max(0, clientX - rect.left));
    setHover({ x, v: v ?? (x / rect.width) * max });
  };

  const valueAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * max;
  };

  // While dragging, move the fill directly (every pointer event, no waiting
  // for React), and tell the parent at most once per frame.
  const paint = (v: number) => {
    const p = `${Math.min(100, Math.max(0, (v / max) * 100))}%`;
    if (fillRef.current) fillRef.current.style.width = p;
    if (thumbRef.current) thumbRef.current.style.left = p;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = ref.current!;
    el.setPointerCapture(e.pointerId);
    dragging.current = true;
    el.classList.add("dragging");
    let v = valueAt(e.clientX);
    paint(v);
    onChange(v);
    track(e.clientX, v);
    const move = (ev: PointerEvent) => {
      v = valueAt(ev.clientX);
      paint(v);
      track(ev.clientX, v);
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => onChange(v));
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      cancelAnimationFrame(frame.current);
      dragging.current = false;
      el.classList.remove("dragging");
      const r = el.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top - 6 || ev.clientY > r.bottom + 6) setHover(null);
      onChange(v);
      onCommit?.(v);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div
      ref={ref}
      className={`slider ${className}`}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => !dragging.current && track(e.clientX)}
      onPointerLeave={() => !dragging.current && setHover(null)}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      onKeyDown={(e) => {
        const step = max / 20;
        if (e.key === "ArrowRight") (onCommit ?? onChange)(Math.min(max, value + step));
        if (e.key === "ArrowLeft") (onCommit ?? onChange)(Math.max(0, value - step));
      }}
    >
      <div className="slider-track">
        <div ref={fillRef} className="slider-fill" style={{ width: `${pct}%` }} />
      </div>
      {thumb && <div ref={thumbRef} className="slider-thumb" style={{ left: `${pct}%` }} />}
      {hoverLine && hover && <div className="slider-hover-line" style={{ left: hover.x }} />}
      {tip && hover && (
        <div className="slider-tip" style={{ left: hover.x }}>
          {tip(hover.v)}
        </div>
      )}
    </div>
  );
}

/** Sleep timer: pause after a while, or after the current song. */
function SleepButton() {
  const { until, endOfSong } = useStore(sleepStore);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, [until]);
  const active = !!until || endOfSong;
  const left = until ? Math.max(0, Math.round((until - Date.now()) / 60_000)) : 0;
  const label = endOfSong ? "Sleep timer: after this song" : until ? `Sleep timer: ${left} min left` : "Sleep timer";
  return (
    <button
      className={`icon-btn sleep-btn ${active ? "on" : ""}`}
      title={label}
      aria-label={label}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const opt = (m: number | "end", text: string) => ({ label: text, action: () => setSleepTimer(m) });
        openContextMenu({ clientX: r.left, clientY: r.top - 8, preventDefault() {} }, [
          opt(15, "15 minutes"),
          opt(30, "30 minutes"),
          opt(45, "45 minutes"),
          opt(60, "1 hour"),
          opt(120, "2 hours"),
          opt("end", "End of current song"),
          ...(active ? ["separator" as const, opt(0, "Turn off")] : []),
        ]);
      }}
    >
      <MoonIcon size={17} />
      {until ? <span className="sleep-left">{left}</span> : null}
    </button>
  );
}
