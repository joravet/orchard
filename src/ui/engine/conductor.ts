/**
 * The Conductor: owns the queue and decides which player sounds when.
 *
 * Two slots, each with a player and a mixer level. The `live` slot holds the
 * song that's now playing; the other one gets the next song ready, or is still
 * letting the previous song fade out ("leaving").
 *
 * How races are kept out:
 *  - `gen` names the current attempt to start the live song. Every skip, pause
 *    or new queue raises it, and async work that finds it changed just returns.
 *  - each slot has a `token`, raised whenever its content is replaced.
 *  - events come from sync(): it compares what listeners last heard with how
 *    things are now. Listeners may call back into the engine at any point.
 *
 * Positions and durations are in song seconds; fades and timers in real ones.
 * They differ when the playback speed isn't 1.
 */
import { PlaybackState, RepeatMode, type MKMediaItem } from "../musickit/types.ts";
import { PlayQueue } from "./queue.ts";
import { Superseded, type Clock, type ConductorDeps, type PlaybackEngine, type SlotId, type SongPlayer, type SongPlayerEvent } from "./types.ts";

const TICK_MS = 250;
/** Seconds of fade. */
const SKIP_OUT = 0.14;
const SKIP_IN = 0.25;
const PAUSE_OUT = 0.18;
const RESUME_IN = 0.22;
/** Gapless: how long before the end the next song is told to play (a ready player needs about this long). */
const START_LEAD = 0.01;
/** Gapless: the old song may run this much past its stated end before it's stopped. */
const RUN_OUT = 0.25;
/** The old song is over but the next one, already told to play, isn't moving: wait this long before showing "loading". */
const GRACE_MS = 300;
const STEADY_MS = 3000;
const QUEUE_DEBOUNCE_MS = 300;
const PRELOAD_RETRY_MS = 10_000;
const INTERRUPT_MS = 5000;
/** Trim silence. */
const QUIET_LUFS = -55;
const QUIET_MS = 1500;
const QUIET_WINDOW = 25;
const QUIET_MIN_LEFT = 1.5;
const QUIET_AFTER = 30;
/**
 * Winding down: near its end, a song that has dropped this far (LU) below its
 * own usual loudness for this long is on its way out, so the crossfade starts
 * then rather than at the fixed time. Far enough down that a quiet bridge
 * before a last chorus normally isn't mistaken for it.
 */
const WIND_DOWN_LU = 12;
const WIND_DOWN_MS = 1250;
const WIND_DOWN_WINDOW = 10;
const WIND_DOWN_AFTER = 45;
/** Readings (4 a second) before a song's usual loudness means anything. */
const USUAL_MIN = 80;
/** This close to the end, a stall is most likely the end itself. */
const END_ZONE = 0.3;
const END_STALL_MS = 1000;

type Slot = {
  readonly id: SlotId;
  readonly player: SongPlayer;
  /** leaving = fading or running out; it's emptied when that's done. */
  status: "empty" | "loading" | "ready" | "leaving";
  item: MKMediaItem | null;
  token: number;
  loading: Promise<void> | null;
  /** Ready at the start of the song and never played. */
  fresh: boolean;
  /** starting = play() was called but hasn't resolved. */
  sound: "off" | "starting" | "on";
  /** A seek the player hasn't finished. */
  seeking: number | null;
  /** A seek asked for while loading: done before the song starts. */
  seekFirst: number | null;
  /** The song ended while a seek back into it was running. */
  endedInSeek: boolean;
  leaveAt: number;
  leaveTimer: unknown;
  /** Set while the pause fade runs. */
  pauseTimer: unknown;
  pausing: Promise<void> | null;
  onEmpty: (() => void)[];
};

/** The next song was told to play while the live one is still running. */
type Handover = { slot: Slot; item: MKMediaItem; index: number; fade: number; kind: string; liveEnded: boolean; grace: unknown };

const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export function createConductor(deps: ConductorDeps): PlaybackEngine {
  const { mixer, settings } = deps;
  const clock = deps.clock ?? realClock;
  const log = deps.log ?? (() => {});
  const queue = new PlayQueue();

  const makeSlot = (id: SlotId): Slot => ({
    id,
    player: deps.players[id],
    status: "empty",
    item: null,
    token: 0,
    loading: null,
    fresh: false,
    sound: "off",
    seeking: null,
    seekFirst: null,
    endedInSeek: false,
    leaveAt: 0,
    leaveTimer: null,
    pauseTimer: null,
    pausing: null,
    onEmpty: [],
  });
  const slots: Record<SlotId, Slot> = { a: makeSlot("a"), b: makeSlot("b") };

  let live: Slot = slots.a;
  let state: number = PlaybackState.none;
  /** What was last asked for: sound or not. */
  let want = false;
  let repeat: number = RepeatMode.none;
  /** The current song played to its end and nothing followed. */
  let finished = false;
  /** Where the current song is (or should start) while no player holds it. */
  let heldTime = 0;
  /** Goes up each time a song becomes "now playing", also when it's the same one again. */
  let playId = 0;
  let handover: Handover | null = null;
  let gen = 0;
  let starting: { promise: Promise<void>; settle: () => void } | null = null;
  let seekGen = 0;

  let tickTimer: unknown = null;
  let steadySince = 0;
  let quietSince: number | null = null;
  let windingSince: number | null = null;
  /** The current song's loudness so far: sum of the power of its readings. */
  let usual = { playId: -1, power: 0, n: 0 };
  let endStall: { time: number; since: number } | null = null;
  let queueChangedAt = -Infinity;
  let preloadRetry: { item: MKMediaItem; at: number } | null = null;
  let interruptedAt = -Infinity;
  let lastChange: Record<string, unknown> | null = null;

  const idle = () => (live === slots.a ? slots.b : slots.a);
  const smooth = (seconds: number) => (settings().smoothSkip ? seconds : 0);
  const has = (s: Slot, item: MKMediaItem | null) => !!item && s.item === item && (s.status === "loading" || s.status === "ready");
  const audible = (s: Slot) => s.sound === "on" && mixer.level(s.id) > 0;
  const nextItem = () => queue.items[queue.nextIndex(repeat)] ?? null;

  // -------------------------------------------------------------------------
  // Time
  // -------------------------------------------------------------------------

  function currentTime(): number {
    if (!finished && live.status === "ready" && has(live, queue.current)) return live.seekFirst ?? live.seeking ?? live.player.time();
    return heldTime;
  }

  const songSeconds = (item: MKMediaItem | null) => (item?.playbackDuration ?? 0) / 1000;
  /** Of the song in a slot: as measured by its player, else as Apple states it. */
  const slotDuration = (s: Slot) => (s.status === "ready" && s.player.duration()) || songSeconds(s.item);
  const currentDuration = () => (has(live, queue.current) ? slotDuration(live) : songSeconds(queue.current));
  /** Real seconds that this many song seconds take. */
  const real = (seconds: number) => {
    const speed = settings().speed;
    return seconds / (speed > 0 ? speed : 1);
  };

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  const listeners = new Map<string, Set<(event: unknown) => void>>();
  function emit(name: string, payload?: unknown): void {
    for (const cb of [...(listeners.get(name) ?? [])]) {
      try {
        cb(payload);
      } catch (err) {
        log(`a ${name} listener failed`, err);
      }
    }
  }

  const told = { version: 0, position: -1, playId: 0, duration: 0, time: 0, state: 0, repeat: 0 };
  let timeDirty = false;
  let timeToldAt = -Infinity;

  /** Tells listeners what changed since they last heard. Each change is marked as told first, so nested calls don't repeat it. */
  function sync(): void {
    if (told.version !== queue.version) {
      told.version = queue.version;
      emit("queueItemsDidChange", queue.items);
    }
    if (told.position !== queue.position) {
      told.position = queue.position;
      emit("queuePositionDidChange", { position: queue.position });
    }
    if (told.playId !== playId) {
      told.playId = playId;
      emit("nowPlayingItemDidChange", { item: queue.current });
    }
    if (Math.abs(told.duration - currentDuration()) > 0.01) {
      told.duration = currentDuration();
      emit("playbackDurationDidChange", { duration: told.duration });
    }
    if (timeDirty) {
      timeDirty = false;
      timeToldAt = clock.now();
      told.time = currentTime();
      emit("playbackTimeDidChange", { currentPlaybackTime: told.time, currentPlaybackDuration: told.duration });
    }
    if (told.repeat !== repeat) {
      told.repeat = repeat;
      emit("repeatModeDidChange", { repeatMode: repeat });
    }
    if (told.state !== state) {
      const oldState = told.state;
      told.state = state;
      emit("playbackStateDidChange", { oldState, state });
    }
  }

  // -------------------------------------------------------------------------
  // Slots
  // -------------------------------------------------------------------------

  function clearPauseTimer(s: Slot): void {
    if (s.pauseTimer === null) return;
    clock.clearTimeout(s.pauseTimer);
    s.pauseTimer = null;
  }

  /** Silent and empty, right now. */
  function empty(s: Slot): void {
    clearPauseTimer(s);
    if (s.leaveTimer !== null) clock.clearTimeout(s.leaveTimer);
    s.leaveTimer = null;
    s.token++;
    mixer.fade(s.id, 0, 0);
    if (s.status !== "empty") {
      s.player.stop();
      mixer.setSong(s.id, null);
    }
    s.status = "empty";
    s.item = null;
    s.loading = null;
    s.fresh = false;
    s.sound = "off";
    s.seeking = s.seekFirst = null;
    s.endedInSeek = false;
    for (const fn of s.onEmpty.splice(0)) fn();
  }

  function leaveIn(s: Slot, seconds: number): void {
    clearPauseTimer(s);
    if (s.leaveTimer !== null) clock.clearTimeout(s.leaveTimer);
    if (s.status !== "leaving") s.token++;
    s.status = "leaving";
    s.item = null;
    s.leaveAt = clock.now() + seconds * 1000;
    s.leaveTimer = clock.setTimeout(() => empty(s), seconds * 1000);
  }

  /** Fades a slot out and empties it. A slot that's already on its way out can only go sooner. */
  function fadeAway(s: Slot, seconds: number, mix = false): void {
    if (s.status === "leaving") seconds = Math.min(seconds, (s.leaveAt - clock.now()) / 1000);
    if (!audible(s) || seconds <= 0) return empty(s);
    mixer.fade(s.id, 0, seconds, mix);
    leaveIn(s, seconds);
  }

  async function load(s: Slot, item: MKMediaItem, at: number, skipSilence = false): Promise<void> {
    empty(s); // level 0 first: the song may run while it loads
    const token = s.token;
    s.status = "loading";
    s.item = item;
    s.fresh = at === 0;
    mixer.setSong(s.id, item.id);
    s.loading = (async () => {
      try {
        await s.player.load(item, at, { skipSilence });
      } catch (err) {
        if (s.token === token) empty(s);
        throw err;
      }
      if (s.token !== token) throw new Superseded();
      s.status = "ready";
      s.loading = null;
    })();
    return s.loading;
  }

  // -------------------------------------------------------------------------
  // Starting the current song
  // -------------------------------------------------------------------------

  /** Cancels any start in progress; whoever waited for it is let go. */
  function newGen(): number {
    gen++;
    const s = starting;
    starting = null;
    s?.settle();
    return gen;
  }

  /** Gets the live slot sounding: loads the current song if needed, then plays. The latest call wins. Never rejects. */
  function start(fadeIn: number): Promise<void> {
    const g = newGen();
    let settle!: () => void;
    const promise = new Promise<void>((r) => (settle = r));
    const mine = { promise, settle };
    starting = mine;
    stopTick();
    state = PlaybackState.loading;
    sync();
    void startSteps(g, fadeIn).then(() => {
      if (starting === mine) starting = null;
      settle();
    });
    return promise;
  }

  async function startSteps(g: number, fadeIn: number): Promise<void> {
    const s = live;
    const item = queue.current;
    let retried = false;
    while (g === gen && item) {
      let loadedHere = false;
      try {
        if (!has(s, item)) {
          while (s.status === "leaving") {
            await new Promise<void>((r) => s.onEmpty.push(r));
            if (g !== gen) return;
          }
          loadedHere = true;
          void load(s, item, heldTime).catch(() => {});
        }
        if (s.loading) await s.loading;
        if (g !== gen) return;
        while (s.seekFirst !== null) {
          const to = s.seekFirst;
          s.seekFirst = null;
          s.seeking = to;
          await s.player.seek(to).catch((err) => log("seek before the start failed", err));
          if (g !== gen) return;
          s.seeking = null;
        }
        if (s.pausing) await within(s.pausing, 500);
        if (g !== gen) return;
        // With a fade, silent until it moves; without one, open right away so the first moment isn't cut.
        mixer.fade(s.id, fadeIn > 0 ? 0 : 1, 0);
        s.sound = "starting";
        s.fresh = false;
        await s.player.play();
        if (g !== gen) return;
        s.sound = "on";
        if (fadeIn > 0) mixer.fade(s.id, 1, fadeIn);
        nowSounding();
        return;
      } catch (err) {
        if (g !== gen) return;
        if (err instanceof Superseded) {
          // Someone else took this player over: don't stay on "loading".
          log("the player was taken over");
          return giveUp();
        }
        // A song made ready earlier (preloaded, or paused for long) gets one
        // fresh load before it counts as broken.
        if (loadedHere || retried) return fail(err);
        log("a prepared song didn't start; loading it again", err);
        retried = true;
        heldTime = currentTime();
        empty(s);
      }
    }
  }

  /** Waits for a promise, but not forever. */
  function within(p: Promise<unknown>, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = clock.setTimeout(resolve, ms);
      const done = () => {
        clock.clearTimeout(t);
        resolve();
      };
      p.then(done, done);
    });
  }

  function nowSounding(): void {
    state = PlaybackState.playing;
    steadySince = clock.now();
    quietSince = null;
    timeDirty = true;
    sync();
    plan();
  }

  /** Stop trying, without an error. */
  function giveUp(): void {
    want = false;
    newGen();
    dropHandover();
    stopTick();
    if (idle().status === "leaving") fadeAway(idle(), smooth(PAUSE_OUT));
    if (live.status === "ready") pausePlayer(live);
    state = PlaybackState.paused;
    sync();
  }

  /** The current song can't play. player.ts decides what's next (skip it, or wait for the connection). */
  function fail(err: unknown): void {
    // (A broken player may say 0; the last reported time is where to resume.)
    heldTime = currentTime() || (live.status === "ready" ? told.time : heldTime);
    want = false;
    newGen();
    dropHandover();
    stopTick();
    if (idle().status === "leaving") fadeAway(idle(), smooth(SKIP_OUT));
    empty(live);
    state = PlaybackState.paused;
    timeDirty = true;
    sync();
    emit("mediaPlaybackError", err);
  }

  /** Makes queue entry `index` the current song at once, and starts it. */
  function moveTo(index: number, fadeIn: number, fadeOut: number, kind: string): Promise<void> {
    const item = queue.items[index];
    if (!item) return Promise.resolve();
    const g = newGen();
    const old = live;
    const other = idle();
    if (handover) {
      clock.clearTimeout(handover.grace);
      if (handover.item !== item) empty(handover.slot);
      handover = null;
    }
    const ready = (s: Slot) => has(s, item) && s.fresh;
    if (ready(other)) live = other;
    else if (ready(old)) live = old; // still loading this very song
    else if (audible(old) || old.status === "leaving") live = other;
    if (live !== old) fadeAway(old, fadeOut);
    if (other.status === "leaving") fadeAway(other, fadeOut);
    if (!ready(live) && live.status !== "leaving") empty(live);

    mixer.setLive(live.id);
    queue.position = index;
    playId++;
    want = true;
    finished = false;
    heldTime = 0;
    seekGen++;
    stopTick();
    state = PlaybackState.loading;
    timeDirty = true;
    lastChange = { kind, song: item.title };
    sync();
    if (g !== gen) return Promise.resolve(); // a listener moved on or paused
    return start(fadeIn);
  }

  // -------------------------------------------------------------------------
  // Timing: runs while a song plays
  // -------------------------------------------------------------------------

  function stopTick(): void {
    if (tickTimer !== null) clock.clearTimeout(tickTimer);
    tickTimer = null;
    quietSince = null;
    windingSince = null;
    endStall = null;
  }

  function tick(): void {
    tickTimer = null;
    if (state !== PlaybackState.playing) return;
    if (clock.now() - timeToldAt >= TICK_MS - 10) timeDirty = true;
    sync();
    plan();
  }

  /**
   * Looks at where the song is, does what's due, and sets the timer for the
   * next look. Everything is read anew each time, so a timer that fires early
   * (the speed changed, playback hiccuped) just sets another one.
   */
  function plan(): void {
    if (tickTimer !== null) clock.clearTimeout(tickTimer);
    tickTimer = null;
    if (state !== PlaybackState.playing) return;
    let wake = TICK_MS;
    if (live.seeking === null && !handover) {
      const time = live.player.time();
      const duration = slotDuration(live);
      const songLeft = duration > 0 ? duration - time : Infinity;
      const left = real(songLeft);
      const fade = fadeSeconds();
      preload(left, real(duration), fade);
      if (endReached(time, songLeft)) return onLiveEnded();
      const ready = !settings().holdAtEnd && has(idle(), nextItem()) && idle().status === "ready" && idle().fresh;
      // Without a measured length (Apple's stated one can be off), only "ended" says when the end is.
      const startAt = fade > 0 ? fade : live.player.duration() > 0 ? START_LEAD : -Infinity;
      if (isQuiet(time, songLeft) && ready) startNext(0, "trimmed silence");
      else if (ready && fade > 0 && left > startAt && isWindingDown(time, left - fade)) startNext(fade, "crossfade");
      else if (left <= startAt + 0.0005) {
        if (ready) startNext(fade, fade > 0 ? "crossfade" : "gapless");
      } else {
        wake = Math.min(wake, (left - startAt) * 1000);
        if (quietSince !== null && ready) wake = Math.min(wake, quietSince + QUIET_MS - clock.now());
      }
    }
    if (tickTimer === null) tickTimer = clock.setTimeout(tick, Math.max(1, wake));
  }

  /** Overlap for the coming change, in real seconds: at most a third of either song, and none when a song repeats itself. */
  function fadeSeconds(): number {
    const wanted = settings().crossfade;
    if (!(wanted > 0) || repeat === RepeatMode.one) return 0;
    const next = nextItem();
    const lengths = [slotDuration(live), has(idle(), next) ? slotDuration(idle()) : songSeconds(next)];
    const fade = Math.min(wanted, ...lengths.filter((x) => x > 0).map((x) => real(x) / 3));
    return fade < 0.05 ? 0 : fade;
  }

  /** The song has been silent for a while near its end. */
  function isQuiet(time: number, left: number): boolean {
    const watch = settings().trimSilence && time > QUIET_AFTER && left < QUIET_WINDOW && left > QUIET_MIN_LEFT;
    const loudness = watch ? mixer.loudnessNow(live.id) : null;
    if (loudness === null || loudness >= QUIET_LUFS) {
      quietSince = null;
      return false;
    }
    quietSince ??= clock.now();
    return clock.now() - quietSince >= QUIET_MS;
  }

  /** Is the song fading out by itself, up to WIND_DOWN_WINDOW before the crossfade is due? */
  function isWindingDown(time: number, early: number): boolean {
    const loudness = mixer.loudnessNow(live.id);
    if (usual.playId !== playId) usual = { playId, power: 0, n: 0 };
    if (loudness === null) return false;
    const usually = usual.n >= USUAL_MIN ? 10 * Math.log10(usual.power / usual.n) : null;
    const down = usually !== null && time > WIND_DOWN_AFTER && early < WIND_DOWN_WINDOW && loudness < usually - WIND_DOWN_LU;
    if (!down) {
      windingSince = null;
      usual.power += 10 ** (Math.max(loudness, -70) / 10);
      usual.n++;
      return false;
    }
    windingSince ??= clock.now();
    return clock.now() - windingSince >= WIND_DOWN_MS;
  }

  /** Stuck in the last moment without an "ended": count it as the end. */
  function endReached(time: number, left: number): boolean {
    if (left > END_ZONE) endStall = null;
    else if (!endStall || endStall.time !== time) endStall = { time, since: clock.now() };
    else return clock.now() - endStall.since >= END_STALL_MS;
    return false;
  }

  /** Gets the next song ready in the other player, once that's worth it. */
  function preload(left: number, duration: number, fade: number): void {
    const s = idle();
    const item = nextItem();
    if (!item || s.status === "leaving" || (has(s, item) && s.fresh)) return;
    const now = clock.now();
    const soon = duration <= 30 || left <= fade + 20;
    if (!soon && now - steadySince < STEADY_MS) return;
    if (now - queueChangedAt < QUEUE_DEBOUNCE_MS) return;
    if (preloadRetry?.item === item && now < preloadRetry.at) return;
    // (Between songs that follow each other directly, silence is part of the record.)
    load(s, item, 0, fade > 0).then(plan, (err) => {
      if (err instanceof Superseded) return;
      log("couldn't get the next song ready yet", err);
      preloadRetry = { item, at: clock.now() + PRELOAD_RETRY_MS };
    });
  }

  // -------------------------------------------------------------------------
  // Moving on by itself
  // -------------------------------------------------------------------------

  /** The next song is ready: play it now. The change itself happens once it moves. */
  function startNext(fade: number, kind: string): void {
    const s = idle();
    const h: Handover = { slot: s, item: s.item!, index: queue.nextIndex(repeat), fade, kind, liveEnded: false, grace: null };
    handover = h;
    mixer.fade(s.id, fade > 0 ? 0 : 1, 0);
    s.sound = "starting";
    s.player.play().then(
      () => handover === h && takeOver(h),
      (err) => handover === h && handoverFailed(h, err)
    );
  }

  function takeOver(h: Handover): void {
    clock.clearTimeout(h.grace);
    handover = null;
    const old = live;
    const s = h.slot;
    const left = h.liveEnded ? 0 : Math.max(0, real(slotDuration(old) - old.player.time()));
    const fade = Math.min(h.fade, left);
    live = s;
    s.sound = "on";
    s.fresh = false;
    if (fade > 0.02) {
      mixer.fade(s.id, 1, fade, true);
      fadeAway(old, fade, true);
    } else {
      if (h.fade > 0) mixer.fade(s.id, 1, 0);
      if (h.liveEnded) empty(old);
      else if (left > 1) fadeAway(old, RUN_OUT); // trimmed: only silence is left
      else leaveIn(old, left + RUN_OUT); // its last moments play out; "ended" empties it sooner
    }
    mixer.setLive(s.id);
    queue.position = h.index;
    playId++;
    heldTime = 0;
    seekGen++;
    stopTick();
    lastChange = { kind: h.kind, song: h.item.title, seconds: fade };
    nowSounding();
  }

  function handoverFailed(h: Handover, err: unknown): void {
    log("the next song didn't start; trying again after this one", err);
    preloadRetry = { item: h.item, at: clock.now() + PRELOAD_RETRY_MS };
    dropHandover();
    if (h.liveEnded) onLiveEnded();
    else plan();
  }

  function dropHandover(): void {
    if (!handover) return;
    clock.clearTimeout(handover.grace);
    empty(handover.slot);
    handover = null;
  }

  function onLiveEnded(): void {
    live.sound = "off";
    if (!want) return finish(state);
    if (handover) return waitForHandover(handover);
    if (settings().holdAtEnd) return finish(PlaybackState.paused);
    if (queue.nextIndex(repeat) < 0) return finish(PlaybackState.completed);
    const s = idle();
    if (has(s, nextItem()) && s.status === "ready" && s.fresh) {
      startNext(0, "gapless (at the end)");
      if (handover) waitForHandover(handover);
      return;
    }
    const g = gen;
    heldTime = currentTime();
    stopTick();
    // player.ts keeps the play button steady from "ended" until the next song plays.
    if (repeat !== RepeatMode.one) state = PlaybackState.ended;
    sync();
    if (g === gen) void moveTo(queue.nextIndex(repeat), 0, 0, "loaded after the end");
  }

  /** The old song is over and the next is about to move: normally a matter of milliseconds. */
  function waitForHandover(h: Handover): void {
    if (h.liveEnded) return;
    h.liveEnded = true;
    h.grace = clock.setTimeout(() => {
      if (handover !== h) return;
      const g = gen;
      stopTick();
      if (repeat !== RepeatMode.one) state = PlaybackState.ended;
      sync();
      if (g === gen && handover === h) void moveTo(h.index, 0, 0, "slow start");
    }, GRACE_MS);
  }

  /** The current song is over and nothing follows. */
  function finish(to: number): void {
    heldTime = currentDuration();
    finished = true;
    want = false;
    newGen();
    dropHandover();
    stopTick();
    empty(live);
    state = to;
    timeDirty = true;
    sync();
  }

  /** After a queue or repeat change: a song that was just starting may no longer be the next one. */
  function nextMayHaveChanged(): void {
    queueChangedAt = clock.now();
    if (!handover || nextItem() === handover.item) return;
    const ended = handover.liveEnded;
    dropHandover();
    if (ended) onLiveEnded();
  }

  // -------------------------------------------------------------------------
  // Player events
  // -------------------------------------------------------------------------

  function onPlayerEvent(s: Slot, e: SongPlayerEvent): void {
    if (s.status === "empty" || s.status === "loading") return; // leftovers of the previous song
    if (s.status === "leaving") {
      if (e.type === "ended" || e.type === "error" || e.type === "interrupted") empty(s);
      return;
    }
    if (s !== live) {
      if (e.type !== "error") return;
      if (handover?.slot === s) return handoverFailed(handover, e.error);
      log("the prepared song broke", e.error);
      preloadRetry = { item: s.item!, at: clock.now() + PRELOAD_RETRY_MS };
      return empty(s);
    }
    switch (e.type) {
      case "waiting":
        if (state !== PlaybackState.playing || handover) return;
        // Players often report "waiting" just before "ended": keep the timing going then.
        if (s.seeking === null && slotDuration(s) - s.player.time() < END_ZONE) return;
        stopTick();
        state = PlaybackState.waiting;
        return sync();
      case "playing":
        if (state === PlaybackState.waiting && want) nowSounding();
        return;
      case "ended":
        if (s.seeking !== null && s.seeking < slotDuration(s) - 1) {
          s.endedInSeek = true;
          return;
        }
        return onLiveEnded();
      case "interrupted":
        if (!want || handover || s.sound === "off") return;
        s.sound = "off";
        if (clock.now() - interruptedAt < INTERRUPT_MS) {
          interruptedAt = -Infinity;
          return giveUp();
        }
        interruptedAt = clock.now();
        log("playback was interrupted; resuming");
        void start(smooth(RESUME_IN));
        return;
      case "error":
        if (handover) return onLiveEnded(); // the next song is already starting
        if (want) return fail(e.error);
        // Broke while paused: nobody needs to know, play() loads it again.
        heldTime = currentTime() || told.time;
        return empty(s);
    }
  }
  for (const s of [slots.a, slots.b]) s.player.onEvent((e) => onPlayerEvent(s, e));

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  function pausePlayer(s: Slot): void {
    clearPauseTimer(s);
    s.sound = "off";
    const p = s.player.pause().catch((err) => log("pause failed", err));
    s.pausing = p;
    void p.then(() => {
      if (s.pausing === p) s.pausing = null;
    });
  }

  function play(): Promise<void> {
    if (!queue.current) return Promise.resolve();
    if (want) return starting?.promise ?? Promise.resolve();
    if (finished) {
      const next = queue.nextIndex(repeat);
      return moveTo(next >= 0 ? next : queue.position, smooth(RESUME_IN), 0, "played on");
    }
    want = true;
    if (live.pauseTimer !== null) {
      // Still fading out: just come back up.
      clearPauseTimer(live);
      mixer.fade(live.id, 1, smooth(RESUME_IN));
      nowSounding();
      return Promise.resolve();
    }
    return start(smooth(RESUME_IN));
  }

  function pause(): Promise<void> {
    if (!want) return Promise.resolve();
    want = false;
    newGen();
    if (handover) {
      const ended = handover.liveEnded;
      dropHandover();
      if (ended) {
        finish(PlaybackState.paused);
        return Promise.resolve();
      }
    }
    stopTick();
    const out = smooth(PAUSE_OUT);
    // Mid-crossfade: the old song just goes; resuming continues the new one.
    if (idle().status === "leaving") fadeAway(idle(), out);
    const s = live;
    if (s.status === "ready" && s.sound !== "off") {
      if (out > 0 && audible(s)) {
        mixer.fade(s.id, 0, out);
        s.pauseTimer = clock.setTimeout(() => pausePlayer(s), out * 1000);
      } else pausePlayer(s);
    }
    state = PlaybackState.paused;
    timeDirty = true;
    sync();
    return Promise.resolve();
  }

  /** Forgets what's loaded and stops the sound. Leaves `live` on a slot that's free soonest. */
  function silence(): void {
    want = false;
    finished = false;
    heldTime = 0;
    seekGen++;
    newGen();
    dropHandover();
    stopTick();
    fadeAway(live, smooth(SKIP_OUT));
    if (idle().status === "leaving") fadeAway(idle(), smooth(SKIP_OUT));
    else empty(idle());
    if (live.status === "leaving" && idle().status === "empty") live = idle();
    mixer.setLive(live.id);
  }

  async function seekToTime(seconds: number): Promise<void> {
    if (!queue.current || !Number.isFinite(seconds)) return;
    const duration = currentDuration();
    const to = Math.max(0, duration > 0 ? Math.min(seconds, duration - 0.1) : seconds);
    const n = ++seekGen;
    const s = live;
    const restart = !!handover?.liveEnded; // the song was over, but the next hadn't begun
    dropHandover();
    if (idle().status === "leaving") {
      fadeAway(idle(), 0.1);
      if (s.sound === "on" && want) mixer.fade(s.id, 1, 0.1);
    }
    finished = false;
    heldTime = to;
    quietSince = null;
    windingSince = null;
    endStall = null;
    if (state === PlaybackState.completed) state = PlaybackState.paused;
    if (has(s, queue.current)) s.fresh = false;
    timeDirty = true;
    if (!has(s, queue.current) || s.status !== "ready") {
      // Not loaded yet: it starts there.
      if (s.status === "loading") s.seekFirst = to;
      return sync();
    }
    s.seekFirst = null;
    s.seeking = to;
    s.endedInSeek = restart;
    const token = s.token;
    sync();
    if (n !== seekGen || token !== s.token) return; // a listener seeked or skipped
    try {
      await s.player.seek(to);
    } catch (err) {
      if (!(err instanceof Superseded)) log("seek failed", err);
    }
    if (n !== seekGen || token !== s.token) return;
    s.seeking = null;
    const ended = s.endedInSeek;
    s.endedInSeek = false;
    timeDirty = true;
    sync();
    if (ended && want && live === s && s.token === token) return start(0);
    plan();
  }

  /** Runs a queue edit; the first songs in an empty queue also make a "now playing" (not started). */
  function edit(change: () => void): void {
    const had = queue.current;
    const { version } = queue;
    change();
    if (queue.version === version) return;
    if (!had && queue.current) {
      playId++;
      state = PlaybackState.paused;
    }
    nextMayHaveChanged();
    sync();
  }

  return {
    get playbackState() {
      return state;
    },
    get isPlaying() {
      return state === PlaybackState.playing;
    },
    get currentPlaybackTime() {
      return currentTime();
    },
    get currentPlaybackDuration() {
      return currentDuration();
    },
    get nowPlayingItem() {
      return queue.current;
    },
    queue,
    get repeatMode() {
      return repeat;
    },
    set repeatMode(mode: number) {
      if (mode === repeat) return;
      repeat = mode;
      nextMayHaveChanged();
      sync();
    },

    async setQueue({ items, startWith = 0, startPlaying = false }) {
      const had = queue.current;
      silence();
      queue.set(items, startWith);
      queueChangedAt = clock.now();
      if (had || queue.current) playId++;
      state = queue.current ? PlaybackState.paused : PlaybackState.none;
      timeDirty = true;
      const g = gen;
      sync();
      if (startPlaying && g === gen) await play();
    },
    async playNext({ items }) {
      edit(() => queue.insertNext(items));
    },
    async playLater({ items }) {
      edit(() => queue.append(items));
    },
    removeAt(indices) {
      edit(() => queue.removeAt(indices));
    },
    move(from, to) {
      edit(() => queue.move(from, to));
    },

    play,
    pause,
    async stop() {
      if (!queue.current) return;
      silence();
      state = PlaybackState.stopped;
      timeDirty = true;
      sync();
    },
    async skipToNextItem() {
      const next = queue.skipIndex(repeat);
      if (next >= 0) await moveTo(next, smooth(SKIP_IN), smooth(SKIP_OUT), "skip");
    },
    async skipToPreviousItem() {
      if (queue.position > 0) await moveTo(queue.position - 1, smooth(SKIP_IN), smooth(SKIP_OUT), "skip");
      else await seekToTime(0);
    },
    async changeToMediaAtIndex(index) {
      await moveTo(index, smooth(SKIP_IN), smooth(SKIP_OUT), "skip");
    },
    seekToTime,

    addEventListener(name, cb) {
      let set = listeners.get(name);
      if (!set) listeners.set(name, (set = new Set()));
      set.add(cb);
    },
    removeEventListener(name, cb) {
      listeners.get(name)?.delete(cb);
    },
    debug() {
      const slot = (s: Slot) => ({
        role: s === live ? "live" : "other",
        status: s.status,
        sound: s.sound,
        song: s.item?.title ?? s.item?.id ?? null,
        level: mixer.level(s.id),
        time: s.player.time(),
        duration: s.player.duration(),
      });
      const next = nextItem();
      return {
        phase: handover ? "starting next" : idle().status === "leaving" ? "overlapping" : "single",
        state,
        want,
        finished,
        position: queue.position,
        length: queue.length,
        next: next?.title ?? next?.id ?? null,
        nextReady: has(idle(), next) && idle().status === "ready" && idle().fresh,
        crossfade: fadeSeconds(),
        speed: settings().speed,
        lastChange,
        a: slot(slots.a),
        b: slot(slots.b),
      };
    },
  };
}
