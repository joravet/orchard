/**
 * The second player ("deck") for true crossfades.
 *
 * Apple songs: a second MusicKit in a hidden same-origin frame inside this
 * page. Its media element is fed into Orchard's own audio engine (the same
 * AudioContext), so the old song keeps its EQ, normalization, headphone
 * correction and output device while it fades out.
 *
 * Two things MusicKit would otherwise do are switched off in that frame:
 *   - "One player per site": every MusicKit writes its serial to localStorage
 *     "mk-player-tsid" and pauses when another one does (that paused the main
 *     player in the two-player test). The frame keeps its serial under its
 *     own key and ignores the main player's.
 *   - Play reporting (privateEnabled) and the OS media controls, so the few
 *     seconds it plays don't count as a play or take over the media keys.
 *
 * Local files: a plain second <audio> element.
 */
import { mk } from "../musickit/bridge";
import type { MKMediaItem, MusicKitInstance } from "../musickit/types";

export type DeckSource = { kind: "apple"; id: string; ids: string[] } | { kind: "file"; url: string };

export type Deck = {
  kind: "apple" | "file";
  /** Load the song and start it at `at` seconds. The engine keeps it silent. Resolves once it's playing. */
  start(src: DeckSource, at: number): Promise<void>;
  seek(at: number): Promise<void>;
  /** Precise playback position (seconds), or null when not playing. */
  time(): number | null;
  duration(): number;
  playing(): boolean;
  setRate(rate: number): void;
  stop(): void;
};

/** The engine connects each element the deck plays through (set by audio.ts). */
let attach: (el: HTMLMediaElement) => void = () => {};
export function onDeckElement(fn: (el: HTMLMediaElement) => void): void {
  attach = fn;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(40);
  }
}

/** The catalog id (preferred) and the other ids a queue item can be loaded by. */
export function deckIds(item: MKMediaItem | null | undefined): string[] {
  if (!item) return [];
  const pp = (item.attributes?.playParams ?? (item as { playParams?: { id?: string; catalogId?: string } }).playParams) as { id?: string; catalogId?: string } | undefined;
  const ids = [pp?.catalogId, /^\d+$/.test(item.id) ? item.id : undefined, pp?.id, item.id].filter((x): x is string => !!x);
  return [...new Set(ids)];
}

// ---------------------------------------------------------------------------
// Apple: a second MusicKit in a hidden frame
// ---------------------------------------------------------------------------

const MUSICKIT_URL = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
type FrameWindow = Window & typeof globalThis & { MusicKit?: { configure(o: Record<string, unknown>): Promise<MusicKitInstance> | MusicKitInstance; getInstance(): MusicKitInstance } };
type Tokens = { developerToken?: string; musicUserToken?: string; bitrate?: number };

function cookie(name: string): string | null {
  const hit = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null;
}

/** Before MusicKit loads in the frame: keep it out of the one-player rule, the media keys and the OS overlay. */
function isolate(win: FrameWindow, onPlay: (el: HTMLMediaElement) => void): void {
  const KEY = "mk-player-tsid";
  const OWN = `${KEY}-orchard-deck`;
  const proto = win.Storage.prototype;
  const set = proto.setItem;
  const get = proto.getItem;
  const remove = proto.removeItem;
  const swap = (k: string) => (k === KEY ? OWN : k);
  proto.setItem = function (this: Storage, k: string, v: string) {
    return set.call(this, swap(k), v);
  };
  proto.getItem = function (this: Storage, k: string) {
    return get.call(this, swap(k));
  };
  proto.removeItem = function (this: Storage, k: string) {
    return remove.call(this, swap(k));
  };
  win.addEventListener("storage", (e) => (e.key === KEY || e.key === OWN) && e.stopImmediatePropagation(), true);
  const quiet = { metadata: null, playbackState: "none", setActionHandler() {}, setPositionState() {}, setMicrophoneActive() {}, setCameraActive() {} };
  try {
    Object.defineProperty(win.navigator, "mediaSession", { configurable: true, get: () => quiet });
  } catch {
    /* not critical */
  }
  // Every element MusicKit plays through goes into Orchard's engine before it makes a sound.
  const mproto = win.HTMLMediaElement.prototype;
  const play = mproto.play;
  mproto.play = function (this: HTMLMediaElement, ...args: []) {
    try {
      onPlay(this);
      attach(this);
    } catch (err) {
      console.warn("[orchard] crossfade: couldn't route the second player", err);
    }
    return play.apply(this, args);
  };
}

let appleDeckPromise: Promise<Deck> | null = null;
let appleDeckFailures = 0;
let appleDeckError: Error | null = null;

/** The Apple deck (created once, on the first crossfade). After two failed starts it stops trying until Orchard restarts. */
export function appleDeck(): Promise<Deck> {
  // The dev mock has no second MusicKit: it supplies a stand-in.
  const hook = (window as unknown as { __orchardMockDeck?: (attach: (el: HTMLMediaElement) => void) => Deck }).__orchardMockDeck;
  if (hook) return Promise.resolve(hook(attach));
  if (appleDeckFailures >= 2 && appleDeckError) return Promise.reject(appleDeckError);
  appleDeckPromise ??= createAppleDeck().catch((err) => {
    appleDeckPromise = null;
    appleDeckFailures++;
    appleDeckError = new Error(`the second player couldn't start: ${err instanceof Error ? err.message : String(err)}`);
    console.warn("[orchard] crossfade:", appleDeckError.message);
    throw appleDeckError;
  });
  return appleDeckPromise;
}

async function createAppleDeck(): Promise<Deck> {
  const main = mk() as MusicKitInstance & Tokens;
  const developerToken = main.developerToken;
  const userToken = main.musicUserToken || cookie("media-user-token") || undefined;
  if (!developerToken) throw new Error("no developer token on the page");
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("allow", "autoplay; encrypted-media");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;left:-10px;top:-10px";
  document.body.appendChild(frame);
  try {
    return await setUpAppleDeck(frame, developerToken, userToken, main);
  } catch (err) {
    frame.remove(); // don't leave a half-started player behind
    throw err;
  }
}

async function setUpAppleDeck(frame: HTMLIFrameElement, developerToken: string, userToken: string | undefined, main: MusicKitInstance & Tokens): Promise<Deck> {
  const win = frame.contentWindow as FrameWindow | null;
  const doc = frame.contentDocument;
  if (!win || !doc) throw new Error("frame not reachable");
  let el: HTMLMediaElement | null = null;
  // Elements aren't always in the DOM: remember the one MusicKit starts.
  isolate(win, (e) => (el = e));
  const script = doc.createElement("script");
  script.src = MUSICKIT_URL;
  (doc.head ?? doc.documentElement).appendChild(script);
  await until(() => typeof win.MusicKit?.configure === "function", 20_000, "MusicKit to load in the second player");
  const inst = (await win.MusicKit!.configure({
    developerToken,
    app: { name: "Orchard", build: "1.0" },
    storefrontId: main.storefrontId,
    privateEnabled: true, // the overlap isn't a play: no play reporting
    suppressErrorDialog: true,
  })) as MusicKitInstance & Tokens & { autoplayEnabled?: boolean; privateEnabled?: boolean };
  const k = inst ?? win.MusicKit!.getInstance();
  if (!k.isAuthorized && userToken) k.musicUserToken = userToken;
  await until(() => k.isAuthorized, 8000, "the second player to sign in");
  try {
    k.autoplayEnabled = false;
    k.privateEnabled = true;
  } catch {
    /* older MusicKit */
  }
  console.info("[orchard] crossfade: second player ready");

  const element = () => {
    // The element MusicKit is playing through (it can switch between songs).
    const all = [...doc.querySelectorAll("audio, video")] as HTMLMediaElement[];
    return el && !el.paused ? el : (all.find((e) => !e.paused) ?? el);
  };
  const time = () => {
    const e = element();
    if (!e || e.paused) return null;
    const t = k.currentPlaybackTime;
    return Math.abs(e.currentTime - t) < 2 ? e.currentTime : t;
  };
  const seek = async (at: number) => {
    await k.seekToTime(Math.max(0, at));
    await until(() => k.isPlaying && time() !== null, 6000, "the second player to seek");
  };
  return {
    kind: "apple",
    async start(src, at) {
      if (src.kind !== "apple") throw new Error("wrong source");
      try {
        (k as unknown as { bitrate: number }).bitrate = main.bitrate ?? (k as unknown as { bitrate: number }).bitrate;
      } catch {
        /* keep its default */
      }
      let queued = false;
      for (const id of src.ids) {
        try {
          await k.setQueue({ song: id, startPlaying: false });
          if (k.queue?.length) {
            queued = true;
            break;
          }
        } catch (err) {
          console.info(`[orchard] crossfade: second player couldn't queue ${id}`, err);
        }
      }
      if (!queued) throw new Error("the second player couldn't load this song");
      k.volume = 1;
      await k.play();
      await until(() => k.isPlaying && time() !== null, 10_000, "the second player to start");
      await seek(at);
    },
    seek,
    time,
    duration: () => k.currentPlaybackDuration || 0,
    playing: () => k.isPlaying,
    setRate(rate) {
      const e = element();
      if (e && Math.abs(e.playbackRate - rate) > 1e-4) {
        e.preservesPitch = false; // plain resampling: exact timing (it is silent while being corrected)
        e.playbackRate = rate;
      }
    },
    stop() {
      const e = element();
      if (e) e.playbackRate = 1;
      void Promise.resolve(k.stop()).catch(() => {});
    },
  };
}

// ---------------------------------------------------------------------------
// Local files: a second <audio>
// ---------------------------------------------------------------------------

let fileEl: HTMLAudioElement | null = null;

export function fileDeck(): Deck {
  if (!fileEl) {
    fileEl = new Audio();
    fileEl.preload = "auto";
    fileEl.crossOrigin = "anonymous";
    fileEl.dataset.orchardDeck = "1"; // not the main player: the engine routes it separately
  }
  const el = fileEl;
  const playing = () => !el.paused && el.readyState >= 2;
  return {
    kind: "file",
    async start(src, at) {
      if (src.kind !== "file") throw new Error("wrong source");
      if (el.src !== src.url) {
        el.src = src.url;
        await until(() => el.readyState >= 1, 8000, "the file to load");
      }
      el.currentTime = Math.max(0, at);
      attach(el);
      await el.play();
      await until(playing, 6000, "the file to start");
    },
    async seek(at) {
      el.currentTime = Math.max(0, at);
      await until(playing, 4000, "the file to seek");
    },
    time: () => (playing() ? el.currentTime : null),
    duration: () => el.duration || 0,
    playing,
    setRate(rate) {
      if (Math.abs(el.playbackRate - rate) > 1e-4) {
        el.preservesPitch = false; // plain resampling: exact timing (it is silent while being corrected)
        el.playbackRate = rate;
      }
    },
    stop() {
      el.pause();
      el.playbackRate = 1;
    },
  };
}
