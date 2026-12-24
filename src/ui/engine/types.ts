/**
 * How the two-player engine's parts connect. Read this first.
 *
 *   player.ts ──► Conductor (queue, timing, what plays when)
 *                   ├─► SongPlayer "a" ─┐   (each plays ONE song; today a
 *                   ├─► SongPlayer "b" ─┤    MusicKit in a hidden frame)
 *                   └─► Mixer ◄─────────┘   (levels, loudness, EQ chain)
 *
 * One player plays while the other gets the next song ready. At the end of a
 * song they overlap (crossfade) or follow each other directly (gapless), and
 * swap roles. Nobody hands a song over halfway, so nothing needs lining up.
 *
 * The Conductor knows nothing about MusicKit, the DOM or Web Audio: it only
 * uses the interfaces below, so it can be tested with fakes, and a SongPlayer
 * can be replaced by another kind later.
 */
import type { MKMediaItem, MKQueue, Resource } from "../musickit/types.ts";

export type SlotId = "a" | "b";

// ---------------------------------------------------------------------------
// SongPlayer: plays one song
// ---------------------------------------------------------------------------

export type SongPlayerEvent =
  | { type: "waiting" } // ran out of data while playing
  | { type: "playing" } // sound is moving (again)
  | { type: "ended" } // reached the end by itself
  | { type: "interrupted" } // paused by something other than us
  | { type: "error"; error: unknown }; // playback broke after a successful load

/** skipSilence: be ready at the first sound rather than at 0:00 (only when `at` is 0). time() then says where that is. */
export type LoadOptions = { skipSilence?: boolean };

/** What load()/play()/seek() reject with when a newer load() or stop() replaced them. Never shown to the user. */
export class Superseded extends Error {
  constructor() {
    super("superseded");
    this.name = "Superseded";
  }
}

export interface SongPlayer {
  readonly slot: SlotId;
  /**
   * Get a song ready: buffered, paused at `at` seconds, so play() starts within
   * a few ms. Its sound may run while loading: the Mixer level of this slot is
   * 0 then (the Conductor guarantees it). Replaces whatever was loaded.
   * Rejects with the original error (the caller checks it with isNetworkError),
   * or Superseded.
   */
  load(item: MKMediaItem, at?: number, opts?: LoadOptions): Promise<void>;
  /** Resolves once the position is moving. Counts as a real play for Apple from here on (load() doesn't). */
  play(): Promise<void>;
  pause(): Promise<void>;
  /** Keeps playing/paused as it was. The latest seek wins; never hangs (times out and retries once inside). */
  seek(seconds: number): Promise<void>;
  /** Silent and empty. Never rejects. */
  stop(): void;
  /** Precise position in seconds (not MusicKit's whole seconds). 0 when empty. */
  time(): number;
  /** Seconds; 0 when unknown. */
  duration(): number;
  /** True while sound is supposed to be running. */
  playing(): boolean;
  /** One listener is enough (the Conductor's). Events caused by load() itself are not reported. */
  onEvent(cb: (e: SongPlayerEvent) => void): void;
}

// ---------------------------------------------------------------------------
// Mixer: the level of each player
// ---------------------------------------------------------------------------

export interface Mixer {
  /**
   * Fade from the current level to `to` (0..1), starting now, replacing any running fade. seconds = 0: at once.
   * `mix`: one half of a crossfade, so the two songs together should stay equally loud.
   */
  fade(slot: SlotId, to: number, seconds: number, mix?: boolean): void;
  /** The level right now (0..1). */
  level(slot: SlotId): number;
  /** Which song a slot holds, for loudness normalization. null = empty. */
  setSong(slot: SlotId, id: string | null): void;
  /** The slot that is "now playing": it's the one metered and shown in Settings. */
  setLive(slot: SlotId): void;
  /** Loudness of the last ~400 ms in LUFS before any gain (-Infinity = silence, null = unknown). */
  loudnessNow(slot: SlotId): number | null;
}

// ---------------------------------------------------------------------------
// Conductor: the queue and the timing
// ---------------------------------------------------------------------------

/** Read at the moment it's needed, so changed settings apply right away. */
export type MixSettings = {
  /** Seconds of overlap for what's playing now; 0 = gapless (off, or off for this kind of list). */
  crossfade: number;
  /** Move on early when a song ends in silence. */
  trimSilence: boolean;
  /** Short fades on pause, resume and skip. */
  smoothSkip: boolean;
  /** Sleep timer "end of song": never start the next song; player.ts pauses at the end. */
  holdAtEnd: boolean;
  /** Playback speed (1 = normal): song seconds pass this many times faster than real ones. */
  speed: number;
};

/** Injected so tests control time. now() is in milliseconds. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export type ConductorDeps = {
  players: Record<SlotId, SongPlayer>;
  mixer: Mixer;
  settings: () => MixSettings;
  clock?: Clock;
  log?: (...args: unknown[]) => void;
};

/**
 * What player.ts uses in place of MusicKit's playback half. Names and
 * behaviour follow MusicKitInstance (musickit/types.ts) on purpose. Events:
 *   playbackStateDidChange, nowPlayingItemDidChange, queueItemsDidChange,
 *   queuePositionDidChange, playbackTimeDidChange (about 4 per second),
 *   playbackDurationDidChange, repeatModeDidChange, mediaPlaybackError
 *   (payload = the original error).
 */
export interface PlaybackEngine {
  readonly playbackState: number;
  readonly isPlaying: boolean;
  readonly currentPlaybackTime: number;
  readonly currentPlaybackDuration: number;
  readonly nowPlayingItem: MKMediaItem | null;
  /** items keep their identity while they're in the queue (rows are cached by object). */
  readonly queue: MKQueue;
  repeatMode: number;

  /** Replaces the queue; no song is dropped. Doesn't start unless startPlaying. */
  setQueue(o: { items: Resource[]; startWith?: number; startPlaying?: boolean }): Promise<void>;
  playNext(o: { items: Resource[] }): Promise<void>;
  playLater(o: { items: Resource[] }): Promise<void>;
  /** Only songs after the current one can be removed or moved; others are ignored. One queueItemsDidChange per call. */
  removeAt(indices: number[]): void;
  /** `to` is the gap it lands in, counted before the move (like lib/queue moveItem). */
  move(from: number, to: number): void;

  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  skipToNextItem(): Promise<void>;
  skipToPreviousItem(): Promise<void>;
  changeToMediaAtIndex(index: number): Promise<void>;
  seekToTime(seconds: number): Promise<void>;

  addEventListener(name: string, cb: (event: unknown) => void): void;
  removeEventListener(name: string, cb: (event: unknown) => void): void;
  /** For the console: roles, phase, levels, what's preloaded, how the last change went. */
  debug(): Record<string, unknown>;
}

/** engine/conductor.ts exports: createConductor(deps: ConductorDeps): PlaybackEngine */
/** engine/songPlayer.ts exports: createSongPlayer(slot: SlotId): Promise<SongPlayer> (rejects if it can't start) */
/** engine/mixer.ts exports: createMixer(): Mixer | null (null = Web Audio isn't available) */
