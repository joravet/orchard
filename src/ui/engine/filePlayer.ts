/** A song player for local files: a plain <audio> element, in its original quality, through this slot of the mixer. */
import { localFileUrl } from "../native";
import type { MKMediaItem } from "../musickit/types";
import { connectSlotElement, resumeEngine, slotLoudnessNow, slotSolo } from "../state/audio";
import { loadSetting, saveSetting } from "../state/store";
import { findIntro, intros } from "./intro";
import { Superseded, type LoadOptions, type SlotId, type SongPlayer, type SongPlayerEvent } from "./types";

const LOAD_MS = 15_000;
const SEEK_MS = 3_500;
/** Set once a local file was heard through Web Audio here: silence is just a quiet song from then on. */
const HEARD = "local.engineHeard";

/** `onSilent`: Web Audio only gets zeros from local files on this PC (the caller plays them directly instead). */
export function createFilePlayer(slot: SlotId, onSilent: () => void): SongPlayer {
  const el = new Audio();
  el.preload = "auto";
  el.crossOrigin = "anonymous"; // lets Web Audio process it
  let listener: (e: SongPlayerEvent) => void = () => {};
  /** Bumped by load() and stop(). */
  let gen = 0;
  /** Bumped by seek(): the latest one wins. */
  let seeks = 0;
  let cancel: (() => void) | null = null;
  let item: MKMediaItem | null = null;
  let loaded = false;
  let loadingAt = 0;
  let wantPlaying = false;
  let waiting = false;
  let seeking = false;
  let soundCheck: ReturnType<typeof setTimeout> | undefined;

  const emit = (e: SongPlayerEvent) => loaded && listener(e);
  const on = (name: string, fn: () => void) => el.addEventListener(name, () => loaded && wantPlaying && fn());
  on("ended", () => {
    wantPlaying = false;
    emit({ type: "ended" });
  });
  on("waiting", () => {
    if (waiting || seeking) return;
    waiting = true;
    emit({ type: "waiting" });
  });
  on("playing", () => {
    if (seeking) return;
    waiting = false;
    emit({ type: "playing" });
  });
  on("pause", () => {
    if (el.ended || seeking) return;
    wantPlaying = false;
    emit({ type: "interrupted" });
  });
  on("error", () => {
    wantPlaying = false;
    emit({ type: "error", error: broken() });
  });

  /** (Without the path: it goes in the console.) */
  const broken = () => new Error(`this file can't be played (${el.error?.code === 4 ? "missing or unsupported" : `code ${el.error?.code ?? "?"}`})`);

  /** Resolves when the element fires `name`; rejects on an error or a newer load. */
  function event(name: string, ms: number, check: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = (fn: () => void) => () => {
        clearTimeout(timer);
        el.removeEventListener(name, ok);
        el.removeEventListener("error", bad);
        fn();
      };
      const settle = () => {
        try {
          check();
          resolve();
        } catch (err) {
          reject(err);
        }
      };
      const ok = done(settle);
      const bad = done(() => reject(broken()));
      const timer = setTimeout(done(() => reject(new Error(`the file didn't respond (${name})`))), ms);
      el.addEventListener(name, ok);
      el.addEventListener("error", bad);
    });
  }

  async function moveTo(seconds: number, check: () => void): Promise<void> {
    const length = el.duration;
    const to = Math.max(0, Number.isFinite(length) && length > 1 ? Math.min(seconds, length - 0.05) : seconds);
    if (Math.abs(el.currentTime - to) < 0.005 && !el.seeking) return;
    const moved = event("seeked", SEEK_MS, check);
    el.currentTime = to;
    await moved;
  }

  function reset(): number {
    const my = ++gen;
    seeks++;
    clearTimeout(soundCheck);
    cancel?.();
    cancel = null;
    loaded = wantPlaying = waiting = seeking = false;
    el.pause();
    return my;
  }

  async function prepare(next: MKMediaItem, at: number, skipSilence: boolean, check: () => void): Promise<void> {
    if (!next.href) throw new Error("this file has no path");
    if (!connectSlotElement(slot, el)) throw new Error("couldn't route the file through Orchard Audio");
    slotSolo(slot, el);
    el.src = localFileUrl(next.href);
    await event("canplay", LOAD_MS, check);
    let start = at;
    if (skipSilence && at === 0) {
      const known = intros.get(next.id);
      if (known === undefined) {
        await el.play();
        check();
        intros.set(next.id, await findIntro(slot, () => el, check));
        el.pause();
      }
      start = loadingAt = intros.get(next.id)!;
      if (start > 0) console.info(`[orchard] player ${slot}: skipping ${start.toFixed(1)} s of silence before the song`);
    }
    await moveTo(start, check);
    if (el.readyState < 3) await event("canplay", LOAD_MS, check);
  }

  /** The first local files on this PC: does Web Audio get any sound from them? */
  function checkHeard(): void {
    clearTimeout(soundCheck);
    if (loadSetting(HEARD, false)) return;
    let zeros = 0;
    const look = () => {
      if (!loaded || !wantPlaying || el.paused) return;
      const loudness = slotLoudnessNow(slot);
      if (loudness !== null && loudness > -Infinity) return saveSetting(HEARD, true);
      // Exact zeros for 5 s of a playing file (a quiet intro still isn't exactly 0).
      if (loudness === -Infinity && ++zeros >= 10) return onSilent();
      soundCheck = setTimeout(look, 500);
    };
    soundCheck = setTimeout(look, 500);
  }

  return {
    slot,
    load(next: MKMediaItem, at = 0, opts: LoadOptions = {}) {
      const my = reset();
      item = next;
      loadingAt = at;
      const check = () => {
        if (my !== gen) throw new Superseded();
      };
      return new Promise<void>((resolve, reject) => {
        cancel = () => reject(new Superseded());
        prepare(next, at, !!opts.skipSilence, check).then(
          () => {
            if (my !== gen) return reject(new Superseded());
            cancel = null;
            loaded = true;
            resolve();
          },
          (err) => {
            if (my !== gen) return reject(new Superseded());
            cancel = null;
            el.pause();
            reject(err);
          }
        );
      });
    },
    async play() {
      if (!loaded) throw new Superseded();
      const my = gen;
      wantPlaying = true;
      resumeEngine();
      try {
        await el.play();
      } catch (err) {
        if (my !== gen) throw new Superseded();
        if (!wantPlaying || (err as Error)?.name === "AbortError") return; // paused meanwhile
        wantPlaying = false;
        throw err;
      }
      const from = el.currentTime;
      for (const end = Date.now() + 5000; wantPlaying && !el.ended && el.currentTime <= from && Date.now() < end; ) {
        await new Promise((r) => setTimeout(r, 5));
        if (my !== gen) throw new Superseded();
      }
      if (my !== gen) throw new Superseded();
      checkHeard();
    },
    async pause() {
      wantPlaying = false;
      waiting = false;
      if (loaded) el.pause();
    },
    async seek(seconds) {
      if (!loaded) return;
      const my = gen;
      const mine = ++seeks;
      seeking = true;
      try {
        await moveTo(seconds, () => {
          if (my !== gen) throw new Superseded();
        });
        if (mine === seeks && wantPlaying && el.paused) await el.play();
      } catch (err) {
        if (my !== gen) throw new Superseded();
        if (mine === seeks) throw err; // (a newer seek decides)
      } finally {
        if (my === gen && mine === seeks) seeking = false;
      }
    },
    stop() {
      reset();
      item = null;
      if (el.hasAttribute("src")) {
        el.removeAttribute("src");
        el.load(); // lets go of the file
      }
    },
    time: () => (loaded ? el.currentTime : item ? loadingAt : 0),
    duration: () => (!loaded ? 0 : Number.isFinite(el.duration) && el.duration > 0 ? el.duration : (item?.playbackDuration ?? 0) / 1000),
    playing: () => wantPlaying,
    onEvent: (cb) => void (listener = cb),
  };
}

/** One slot that plays both: Apple Music songs through `apple`, local files through `files`. */
export function anySongPlayer(apple: SongPlayer, files: SongPlayer): SongPlayer {
  let now = apple;
  return {
    slot: apple.slot,
    load(item, at, opts) {
      const next = item.type === "local-songs" ? files : apple;
      if (next !== now) {
        now.stop();
        now = next;
        if (next === apple) slotSolo(apple.slot, null);
      }
      return next.load(item, at, opts);
    },
    play: () => now.play(),
    pause: () => now.pause(),
    seek: (s) => now.seek(s),
    stop: () => now.stop(),
    time: () => now.time(),
    duration: () => now.duration(),
    playing: () => now.playing(),
    onEvent(cb) {
      apple.onEvent((e) => now === apple && cb(e));
      files.onEvent((e) => now === files && cb(e));
    },
  };
}
