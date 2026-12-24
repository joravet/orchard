/**
 * One song player of the two-player engine: a MusicKit of its own in a hidden
 * same-origin frame, holding one song at a time. Its media element is fed into
 * this slot of Orchard's audio engine.
 *
 * Kept apart from the page's MusicKit (or they pause each other): its own "mk-player-tsid"
 * (or the players pause each other) and its own quiet media controls.
 *
 * Play reporting: privateEnabled is on while a song is prepared and switched
 * off right before play(), so a preload isn't a play and a real play counts
 * once. Whether MusicKit honours a change at runtime is NOT verified; check
 * Recently Played on a real account.
 */
import { mk } from "../musickit/bridge";
import type { MKMediaItem, MusicKitInstance } from "../musickit/types";
import { applyKitQuality, connectSlotElement, resumeEngine, slotLoudnessNow, watchStreamFormat } from "../state/audio";
import { hookMediaSrc } from "../state/output";
import { introStart, loadAttempts, pickDuration, pickTime, safeText } from "./levels";
import { Superseded, type LoadOptions, type SlotId, type SongPlayer, type SongPlayerEvent } from "./types";

const MUSICKIT_URL = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
const LOAD_MS = 15_000;
const PLAY_MS = 8_000;
const SEEK_MS = 3_500;
/** Look for a song's first sound for at most this long. */
const INTRO_SECONDS = 6;
const INTRO_LUFS = -50;
/** Where songs' sound starts, once found (0 = right away). */
const intros = new Map<string, number>();

type Kit = MusicKitInstance & {
  developerToken?: string;
  musicUserToken?: string;
  bitrate?: number;
  privateEnabled?: boolean;
  autoplayEnabled?: boolean;
};
type FrameWindow = Window & typeof globalThis & { MusicKit?: { configure(o: Record<string, unknown>): Promise<Kit> | Kit; getInstance(): Kit } };

/** Our own time limits. player.ts tries such a song once more, then skips it. */
function tooSlow(what: string): Error {
  const err = new Error(`timed out: ${what}`);
  err.name = "LoadTimeout";
  return err;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Poll until true. `check` throwing (superseded) ends the wait. */
async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw tooSlow(what);
    await sleep(20);
  }
}

/** A promise that can't hang. */
function within<T>(p: T | Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(tooSlow(what)), ms);
    Promise.resolve(p).then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e))
    );
  });
}

/** MusicKit reports a play() overtaken by another call as an AbortError; that isn't a failure. */
function isAbort(err: unknown): boolean {
  const e = err as { name?: string; errorCode?: string; message?: string };
  return /AbortError|interrupted by a (new load|call to pause)/i.test(`${e?.name} ${e?.errorCode} ${e?.message}`);
}

function cookie(name: string): string | undefined {
  const hit = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : undefined;
}

const pageUserToken = () => (mk() as Kit).musicUserToken || cookie("media-user-token");

/** Before MusicKit loads in the frame. */
function isolate(win: FrameWindow, slot: SlotId, onPlay: (el: HTMLMediaElement) => void): void {
  const KEY = "mk-player-tsid";
  const OWN = `${KEY}-orchard-${slot}`;
  const own = (k: string) => (k === KEY ? OWN : k);
  const { getItem, setItem, removeItem } = win.Storage.prototype;
  win.Storage.prototype.getItem = function (this: Storage, k: string) {
    return getItem.call(this, own(k));
  };
  win.Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
    setItem.call(this, own(k), v);
  };
  win.Storage.prototype.removeItem = function (this: Storage, k: string) {
    removeItem.call(this, own(k));
  };
  win.addEventListener("storage", (e) => e.key?.startsWith(KEY) && e.stopImmediatePropagation(), true);
  const quiet = { metadata: null, playbackState: "none", setActionHandler() {}, setPositionState() {}, setMicrophoneActive() {}, setCameraActive() {} };
  try {
    Object.defineProperty(win.navigator, "mediaSession", { configurable: true, get: () => quiet });
  } catch {
    /* not critical */
  }
  hookMediaSrc(win); // uploaded songs play from a plain URL
  watchStreamFormat(win);
  const play = win.HTMLMediaElement.prototype.play;
  win.HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    onPlay(this);
    return play.call(this);
  };
}

export async function createSongPlayer(slot: SlotId): Promise<SongPlayer> {
  const main = mk() as Kit;
  const developerToken = main.developerToken;
  if (!developerToken) throw new Error("no developer token on the page");
  const userToken = pageUserToken();
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("allow", "autoplay; encrypted-media");
  frame.dataset.orchardPlayer = slot;
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;left:-10px;top:-10px";
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow as FrameWindow | null;
    const doc = frame.contentDocument;
    if (!win || !doc) throw new Error("player frame not reachable");

    // The element MusicKit plays through can change between songs.
    let onElement: (el: HTMLMediaElement) => void = () => {};
    isolate(win, slot, (el) => onElement(el));

    const script = doc.createElement("script");
    script.src = MUSICKIT_URL;
    let scriptFailed = false;
    script.onerror = () => (scriptFailed = true);
    (doc.head ?? doc.documentElement).appendChild(script);
    await until(
      () => {
        if (scriptFailed) throw new Error("Failed to fetch MusicKit for the player");
        return typeof win.MusicKit?.configure === "function";
      },
      20_000,
      "MusicKit to load in the player"
    );
    const made = await within(
      win.MusicKit!.configure({
        developerToken,
        app: { name: "Orchard", build: "1.0" },
        storefrontId: main.storefrontId,
        privateEnabled: true,
        suppressErrorDialog: true,
      }),
      15_000,
      "MusicKit to configure in the player"
    );
    const kit = made ?? win.MusicKit!.getInstance();
    if (!kit.isAuthorized && userToken) kit.musicUserToken = userToken;
    await until(() => kit.isAuthorized, 8000, "the player to sign in");
    return songPlayer(slot, win, kit, userToken, (fn) => (onElement = fn));
  } catch (err) {
    frame.remove();
    throw err;
  }
}

function songPlayer(
  slot: SlotId,
  win: FrameWindow,
  kit: Kit,
  initialToken: string | undefined,
  hookElements: (fn: (el: HTMLMediaElement) => void) => void
): SongPlayer {
  let token = initialToken;
  let el: HTMLMediaElement | null = null;
  let listener: (e: SongPlayerEvent) => void = () => {};
  /** Bumped by load() and stop(): anything older must not touch the player. */
  let gen = 0;
  let cancel: (() => void) | null = null;
  /** The last load's kit work, so two loads never drive MusicKit at once. */
  let working: Promise<unknown> = Promise.resolve();
  /** `error`: what MusicKit reported while the song was being queued; `queued`: past that, so an error is final. */
  let loading: { at: number; queued: boolean; error: unknown; fail: (e: unknown) => void } | null = null;
  let loaded = false;
  let item: MKMediaItem | null = null;
  /** True while sound is supposed to be running. */
  let wantPlaying = false;
  let ended = false;
  let waiting = false;
  /** play() is under way: MusicKit passes through "paused" on the way. */
  let starting = false;
  let routeFailed = false;
  let seekTarget: number | null = null;
  let seeking: Promise<void> | null = null;

  const set = (fn: () => void) => {
    try {
      fn();
    } catch {
      /* older MusicKit */
    }
  };
  set(() => (kit.autoplayEnabled = false));
  set(() => (kit.privateEnabled = true));
  applyKitQuality(kit);

  const emit = (e: SongPlayerEvent) => {
    if (loaded && !loading) listener(e);
  };
  const finish = () => {
    if (!wantPlaying || ended || seeking) return;
    ended = true;
    wantPlaying = false;
    emit({ type: "ended" });
  };
  const stalled = () => {
    if (!wantPlaying || waiting || seeking) return;
    waiting = true;
    emit({ type: "waiting" });
  };
  const moving = () => {
    if (!wantPlaying || seeking) return;
    waiting = false;
    emit({ type: "playing" });
  };
  /** A pause we didn't ask for. Checked a moment later: ends and seeks pause briefly too. */
  const paused = () => {
    if (!wantPlaying || seeking || starting) return;
    const my = gen;
    setTimeout(() => {
      if (my !== gen || !wantPlaying || seeking || starting || !el?.paused || el.ended) return;
      if (el.duration && el.duration - el.currentTime < 0.5) return finish();
      wantPlaying = false;
      emit({ type: "interrupted" });
    }, 250);
  };

  const seen = new WeakSet<HTMLMediaElement>();
  hookElements((e) => {
    el = e;
    // Into the mixer before it makes a sound. If that fails, never let it be heard.
    if (!connectSlotElement(slot, e)) {
      e.muted = true;
      routeFailed = true;
    }
    if (seen.has(e)) return;
    seen.add(e);
    const on = (name: string, fn: () => void) => e.addEventListener(name, () => e === el && fn());
    on("ended", finish);
    on("waiting", stalled);
    on("playing", moving);
    on("pause", paused);
  });

  kit.addEventListener("playbackStateDidChange", (ev) => {
    const state = (ev as { state?: number })?.state ?? kit.playbackState;
    if (state === 5 || state === 10) finish();
    else if (state === 8 || state === 9) stalled();
    else if (state === 3 || state === 4) paused();
  });
  kit.addEventListener("mediaPlaybackError", (error) => {
    if (isAbort(error)) return;
    console.warn(`[orchard] player ${slot}: playback error: ${safeText(error)}`);
    // While queueing, another id may still work.
    if (loading?.queued) return loading.fail(error);
    if (loading) return void (loading.error = error);
    if (!loaded) return;
    wantPlaying = false;
    emit({ type: "error", error });
  });

  /** MusicKit's pause/stop can hang or throw; the element is the backstop. */
  const halt = async (how: "pause" | "stop") => {
    try {
      await within(how === "pause" ? kit.pause() : kit.stop(), SEEK_MS, how);
    } catch {
      /* the element below */
    }
    el?.pause();
  };

  /** Seek, with one retry; MusicKit sometimes never answers. */
  const seekOnce = async (seconds: number) => {
    try {
      await within(kit.seekToTime(seconds), SEEK_MS, "seek");
    } catch {
      await within(kit.seekToTime(seconds), SEEK_MS, "seek");
    }
  };

  async function refreshSignIn(): Promise<void> {
    const now = pageUserToken();
    if (now && (now !== token || !kit.isAuthorized)) {
      kit.musicUserToken = now;
      token = now;
    }
    if (!mk().isAuthorized) throw new Error("not signed in to Apple Music");
    await until(() => kit.isAuthorized, 5000, "the player to sign in");
  }

  /** setQueue, play until data flows, pause, seek to the start point. `check` throws once superseded. */
  async function prepare(next: MKMediaItem, from0: number, skipSilence: boolean, check: () => void): Promise<void> {
    let at = from0;
    await refreshSignIn();
    check();
    // Stop the old song while it still counts as a real play, then go private.
    await halt("stop");
    check();
    set(() => (kit.privateEnabled = true));
    set(() => (kit.repeatMode = 0));
    set(() => (kit.shuffleMode = 0));
    set(() => (kit.volume = 1));
    applyKitQuality(kit);

    let queued = false;
    let lastError: unknown = null;
    for (const options of loadAttempts(next)) {
      try {
        // Objects made inside the frame, as MusicKit there expects.
        await kit.setQueue(win.JSON.parse(JSON.stringify({ ...options, startPlaying: false })));
        check();
        if (kit.queue?.length) {
          queued = true;
          break;
        }
      } catch (err) {
        check();
        lastError = err;
        console.info(`[orchard] player ${slot}: couldn't queue a song one way: ${safeText(err)}`);
      }
    }
    if (!queued) throw loading?.error ?? lastError ?? new Error("Apple Music didn't accept this song");
    if (loading) loading.queued = true;

    const start = async () => {
      try {
        await kit.play();
      } catch (err) {
        if (!isAbort(err)) throw err;
      }
    };
    await start();
    check();
    // Data is flowing when the position moves (not by ear: intros can be silent).
    let from = -1;
    let retried = Date.now();
    await until(
      () => {
        check();
        if (routeFailed) throw new Error("couldn't route the player through Orchard Audio");
        if (el && !el.paused) {
          if (from < 0) from = el.currentTime;
          return el.currentTime > from + 0.02;
        }
        if (Date.now() - retried > 3000) {
          retried = Date.now();
          void start().catch(() => {});
        }
        return false;
      },
      LOAD_MS,
      "the song to start loading"
    );
    if (skipSilence && at === 0) {
      at = intros.get(next.id) ?? (await findIntro(check));
      intros.set(next.id, at);
      if (loading) loading.at = at;
      if (at > 0) console.info(`[orchard] player ${slot}: skipping ${at.toFixed(1)} s of silence before the song`);
    }
    await halt("pause");
    check();
    const length = el!.duration;
    const target = Math.max(0, Number.isFinite(length) && length > 1 ? Math.min(at, length - 1) : at);
    try {
      await seekOnce(target);
    } catch (err) {
      check();
      if (at === from0) throw err;
      // Skipping silence is a nicety: if it fails, load the song afresh and start at the beginning.
      console.info(`[orchard] player ${slot}: couldn't skip the silence (${safeText(err)}); starting at 0:00`);
      intros.set(next.id, 0);
      if (loading) loading.at = from0;
      return prepare(next, from0, false, check);
    }
    check();
    await until(
      () => {
        check();
        return !!el && !el.seeking && el.readyState >= 3;
      },
      LOAD_MS,
      "the song to buffer"
    );
    if (!el!.paused) await halt("pause");
    check();
  }

  /** Keep playing (unheard) until there's sound. Nothing within INTRO_SECONDS: start at the beginning after all. */
  async function findIntro(check: () => void): Promise<number> {
    const end = Date.now() + (INTRO_SECONDS + 1.5) * 1000;
    while (el && !el.paused && el.currentTime < INTRO_SECONDS && Date.now() < end) {
      const loudness = slotLoudnessNow(slot);
      if (loudness !== null && loudness > INTRO_LUFS) return introStart(el.currentTime);
      await sleep(50);
      check();
    }
    return 0;
  }

  /** Forget the current song and fail whatever was waiting on it. */
  function supersede(): number {
    const my = ++gen;
    cancel?.();
    cancel = null;
    loading = null;
    loaded = false;
    wantPlaying = false;
    ended = false;
    waiting = false;
    starting = false;
    routeFailed = false;
    seekTarget = null;
    seeking = null;
    return my;
  }

  function load(next: MKMediaItem, at = 0, opts: LoadOptions = {}): Promise<void> {
    const my = supersede();
    item = next;
    const before = working;
    return new Promise<void>((resolve, reject) => {
      let over = false;
      const fail = (err: unknown) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        if (my === gen) {
          // Give up: later steps of this load see a new generation and stop.
          gen++;
          loading = null;
          cancel = null;
          void halt("stop");
        }
        reject(err);
      };
      const timer = setTimeout(() => fail(tooSlow(`loading the song (${LOAD_MS / 1000} s)`)), LOAD_MS);
      cancel = () => fail(new Superseded());
      loading = { at, queued: false, error: null, fail };
      const check = () => {
        if (my !== gen || over) throw new Superseded();
      };
      const work = (async () => {
        await Promise.race([before, sleep(3000)]);
        check();
        await prepare(next, at, !!opts.skipSilence, check);
      })();
      working = work.catch(() => {});
      work.then(() => {
        if (over || my !== gen) return fail(new Superseded());
        over = true;
        clearTimeout(timer);
        loading = null;
        cancel = null;
        loaded = true;
        resolve();
      }, fail);
    });
  }

  async function play(): Promise<void> {
    const my = gen;
    if (!loaded) throw loading ? new Error("the song is still loading") : new Superseded();
    const check = () => {
      if (my !== gen) throw new Superseded();
    };
    wantPlaying = true;
    starting = true;
    ended = false;
    set(() => (kit.privateEnabled = false)); // from here it's a real play
    resumeEngine();
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await within(kit.play(), PLAY_MS, "play");
          break;
        } catch (err) {
          check();
          if (!isAbort(err)) throw err;
          if (!wantPlaying || attempt > 0) break;
        }
      }
      check();
      let from = -1;
      await until(
        () => {
          check();
          if (!wantPlaying) return true; // paused (or ended) meanwhile
          if (!el || el.paused) return false;
          if (from < 0) from = el.currentTime;
          return el.currentTime > from;
        },
        PLAY_MS,
        "playback to start"
      );
    } catch (err) {
      check();
      wantPlaying = false;
      throw err;
    } finally {
      if (my === gen) starting = false;
    }
  }

  async function pause(): Promise<void> {
    wantPlaying = false;
    waiting = false;
    if (loaded) await halt("pause");
  }

  function seek(seconds: number): Promise<void> {
    if (!loaded) return Promise.resolve();
    seekTarget = Math.max(0, seconds);
    const my = gen;
    // One seek at a time; whatever was asked for last is where it ends up.
    seeking ??= (async () => {
      let failed: unknown = null;
      try {
        while (seekTarget !== null) {
          const t: number = seekTarget;
          ended = false;
          try {
            await seekOnce(t);
          } catch (err) {
            if (my === gen && seekTarget === t) failed = err;
          }
          if (my !== gen) throw new Superseded();
          if (seekTarget === t) seekTarget = null;
          else failed = null; // a newer seek decides
        }
        if (wantPlaying && el?.paused && !el.ended) await within(kit.play(), PLAY_MS, "play after seek").catch((err) => (failed ??= err));
        else if (!wantPlaying && el && !el.paused) await halt("pause");
        if (my !== gen) throw new Superseded();
      } finally {
        if (my === gen) {
          seekTarget = null;
          seeking = null;
        }
      }
      // What happened during the seek was held back.
      if (el?.ended) finish();
      else if (wantPlaying && el && (el.paused || el.readyState < 3)) stalled(); // still no data: say so, or nothing would ever recover it
      else if (waiting && wantPlaying && el) moving();
      if (failed) throw failed;
    })();
    return seeking;
  }

  function stop(): void {
    const my = supersede();
    item = null;
    void halt("stop");
    // A step that was already under way could start it again: stop once more after it.
    void working.then(() => (my === gen ? halt("stop") : undefined));
  }

  return {
    slot,
    load,
    play,
    pause,
    seek,
    stop,
    time() {
      if (loading) return loading.at;
      if (!loaded) return 0;
      if (seekTarget !== null) return seekTarget;
      return pickTime(el ? el.currentTime : null, kit.currentPlaybackTime);
    },
    duration() {
      if (!loaded) return 0;
      const song = kit.currentPlaybackDuration || (item?.playbackDuration ?? item?.attributes?.durationInMillis ?? 0) / 1000;
      return pickDuration(el?.duration ?? 0, song, !!el?.currentSrc.startsWith("blob:"));
    },
    playing: () => wantPlaying,
    onEvent(cb) {
      listener = cb;
    },
  };
}
