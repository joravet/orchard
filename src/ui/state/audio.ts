/**
 * Orchard's audio engine.
 *
 * MusicKit plays through an ordinary <audio>/<video> element. We route that
 * element through the Web Audio API:
 *
 *   element ─► input ─┬─► normalize ─► fade ─┬─► correction ─► preamp ─► EQ ×10 ─► stereo width ─► crossfeed ─► limiter ─► volume ─► speakers
 *                     └─► K-weighting ─► L/R meters (loudness, for normalization)
 *   second player ─► tail ─► tail normalize ─► tail fade ─┘   (true crossfades, state/deck.ts)
 *
 * Everything is optional and can be switched off. If Web Audio can't hear the
 * (DRM-protected) stream on this machine, the engine notices the silence,
 * turns itself off and reloads, so playback never breaks.
 */
import { mk } from "../musickit/bridge";
import {
  type PeqProfile,
  type FadeCurve,
  fadeCurve,
  EQ_BANDS,
  EQ_PRESETS,
  blockLoudness,
  dbToGain,
  eqPreamp,
  integratedLoudness,
  volumeCurve,
} from "../lib/loudness";
import { knownMediaElements, mediaElementListeners, outputStore } from "./output";
import { appleDeck, deckIds, fileDeck, onDeckElement, type Deck, type DeckSource } from "./deck";
import { ALIGN_TOLERANCE, COARSE_LIMIT, MEASURE_RANGE, PREP_SECONDS, SWAP_SECONDS, canStartPrepare, measureLag, nextLead, speedCorrection, tailFadeSeconds } from "../lib/crossfade";
import { cacheGet, cacheSet } from "../lib/cache";
import { airCurve, bassCurve, blendLoudness, flatRamp, levelAt, nextRamp, normDb, type Ramp } from "../engine/levels";
import type { SlotId } from "../engine/types";
import { createStore, loadSetting, saveSetting } from "./store";

export type AudioSettings = {
  /** Route audio through Orchard's engine (needed for everything below except quality/curve/speed). */
  engine: boolean;
  quality: "high" | "standard";
  normalize: boolean;
  /** LUFS */
  target: number;
  curve: boolean;
  /** Seconds to fade out the end / in the start of songs (0 = off). */
  fade: number;
  /** Where fades are used (albums, playlists, ...). */
  fadeContexts: string[];
  fadeCurve: FadeCurve;
  /** Skip the silence at the end of songs and start the next one sooner. */
  trimSilence: boolean;
  /** Overlap the songs (a second player plays the old song's ending while the next one starts). Off = fade out, then fade in. */
  overlap: boolean;
  /** Overlapping songs swap their bass and the old one thins out, instead of only fading. */
  djMix: boolean;
  /** Headphone crossfeed (0 = off, 1 = strong). */
  crossfeed: number;
  /** Headphone correction (AutoEQ parametric profile). */
  correctionOn: boolean;
  correction: PeqProfile | null;
  smoothSkip: boolean;
  eqOn: boolean;
  eqPreset: string;
  eqGains: number[];
  /** 0 = mono, 1 = normal, up to 1.6 = wider */
  width: number;
  speedControl: boolean;
  speed: number;
  keepPitch: boolean;
};

const DEFAULTS: AudioSettings = {
  engine: true,
  quality: "high",
  normalize: true,
  target: -14,
  curve: true,
  fade: 0,
  fadeContexts: ["album", "playlist", "library", "artist", "station", "other", "local"],
  fadeCurve: "smooth",
  trimSilence: true,
  overlap: true,
  djMix: true,
  crossfeed: 0,
  correctionOn: false,
  correction: null,
  smoothSkip: true,
  eqOn: false,
  eqPreset: "Flat",
  eqGains: EQ_PRESETS.Flat,
  width: 1,
  speedControl: false,
  speed: 1,
  keepPitch: true,
};

export type EngineStatus = "off" | "waiting" | "active" | "unavailable";

export const audioStore = createStore({
  settings: { ...DEFAULTS, ...loadSetting<Partial<AudioSettings>>("audio", {}) } as AudioSettings,
  status: "waiting" as EngineStatus,
  reason: loadSetting<string | null>("audio.blocked", null),
  sampleRate: 0,
  channels: 0,
  /** Current normalization gain (dB) and the measured loudness of this song. */
  gainDb: 0,
  loudness: null as number | null,
  outputLatencyMs: 0,
  /** The format Apple actually streams, e.g. 'audio/mp4; codecs="mp4a.40.2"'. */
  streamType: null as string | null,
});

/** Human name for a stream MIME type. */
export function streamName(type: string | null): string {
  if (!type) return "—";
  if (/ec-3|ec3/i.test(type)) return "Dolby Atmos (E-AC-3)";
  if (/ac-3/i.test(type)) return "Dolby Digital";
  if (/alac/i.test(type)) return "Apple Lossless";
  if (/mp4a\.40\.(5|29)/i.test(type)) return "HE-AAC";
  if (/mp4a/i.test(type)) return "AAC";
  if (/flac/i.test(type)) return "FLAC";
  return type;
}

/** Watch which audio format MusicKit feeds into Media Source Extensions (in the page, or a player frame). */
export function watchStreamFormat(win: Window & typeof globalThis = window): void {
  try {
    const proto = win.MediaSource.prototype as MediaSource & { __orchardWatched?: boolean };
    if (proto.__orchardWatched) return;
    proto.__orchardWatched = true;
    const add = proto.addSourceBuffer;
    proto.addSourceBuffer = function (this: MediaSource, type: string) {
      if (/^audio\//i.test(type) || /mp4a|ec-3|alac|flac|opus/i.test(type)) {
        audioStore.set({ streamType: type });
        console.info("[orchard] stream format:", type);
      }
      return add.call(this, type);
    };
  } catch {
    /* no MSE */
  }
}

export function setAudio(patch: Partial<AudioSettings>): void {
  const settings = { ...audioStore.get().settings, ...patch };
  audioStore.set({ settings });
  saveSetting("audio", settings);
  apply(patch);
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

type Graph = {
  ctx: AudioContext;
  input: GainNode;
  norm: GainNode;
  fade: GainNode;
  preamp: GainNode;
  corr: BiquadFilterNode[];
  corrGain: GainNode;
  eq: BiquadFilterNode[];
  mid: GainNode[]; // [L->M, R->M]
  side: GainNode[]; // [L->S, R->S]
  limiter: DynamicsCompressorNode;
  volume: GainNode;
  /** Crossfeed amount for each side ([L->R, R->L]) */
  feed: GainNode[];
  meters: AnalyserNode[];
  /** The second player (true crossfades): its own loudness gain and fade, into the shared chain. */
  tailIn: GainNode;
  tailNorm: GainNode;
  tailFade: GainNode;
  /** The raw sound of each player, to measure how far apart they are (crossfade alignment). */
  probeMain: AnalyserNode;
  probeTail: AnalyserNode;
};

let graph: Graph | null = null;
const connected = new WeakSet<HTMLMediaElement>();

function build(): Graph {
  const ctx = new AudioContext({ latencyHint: "playback" });
  const input = ctx.createGain();
  const norm = ctx.createGain();
  const fade = ctx.createGain();
  const preamp = ctx.createGain();
  const eq = EQ_BANDS.map((f, i) => {
    const b = ctx.createBiquadFilter();
    b.type = i === 0 ? "lowshelf" : i === EQ_BANDS.length - 1 ? "highshelf" : "peaking";
    b.frequency.value = f;
    b.Q.value = 1.1;
    return b;
  });

  // Stereo width (mid/side): L' = M + S, R' = M - S, with S scaled by `width`.
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(2);
  const midBus = ctx.createGain();
  const sideBus = ctx.createGain();
  const sideInv = ctx.createGain();
  sideInv.gain.value = -1;
  const mid = [ctx.createGain(), ctx.createGain()];
  const side = [ctx.createGain(), ctx.createGain()];
  mid.forEach((g) => (g.gain.value = 0.5));
  split.connect(mid[0], 0);
  split.connect(mid[1], 1);
  split.connect(side[0], 0);
  split.connect(side[1], 1);
  mid.forEach((g) => g.connect(midBus));
  side.forEach((g) => g.connect(sideBus));
  midBus.connect(merge, 0, 0);
  midBus.connect(merge, 0, 1);
  sideBus.connect(merge, 0, 0);
  sideBus.connect(sideInv);
  sideInv.connect(merge, 0, 1);

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  const volume = ctx.createGain();

  input.connect(norm);
  norm.connect(fade);
  // Headphone correction: up to 10 parametric filters + its own pre-amp.
  const corrGain = ctx.createGain();
  const corr = Array.from({ length: 10 }, () => {
    const b = ctx.createBiquadFilter();
    b.type = "peaking";
    b.frequency.value = 1000;
    b.gain.value = 0;
    return b;
  });
  fade.connect(corrGain);
  const tailIn = ctx.createGain();
  const tailNorm = ctx.createGain();
  const tailFade = ctx.createGain();
  tailFade.gain.value = 0;
  tailIn.connect(tailNorm);
  tailNorm.connect(tailFade);
  tailFade.connect(corrGain);
  const probeMain = ctx.createAnalyser();
  const probeTail = ctx.createAnalyser();
  probeMain.fftSize = probeTail.fftSize = 32768; // ~0.7 s: room to compare at gaps up to MEASURE_RANGE
  input.connect(probeMain);
  tailIn.connect(probeTail);
  let c: AudioNode = corrGain;
  for (const b of corr) {
    c.connect(b);
    c = b;
  }
  c.connect(preamp);
  let prev: AudioNode = preamp;
  for (const b of eq) {
    prev.connect(b);
    prev = b;
  }
  prev.connect(split);
  // Headphone crossfeed (bs2b-style): each ear also hears a low-passed,
  // slightly delayed, quieter copy of the other side, like speakers do.
  const xsplit = ctx.createChannelSplitter(2);
  const xmerge = ctx.createChannelMerger(2);
  merge.connect(xsplit);
  xsplit.connect(xmerge, 0, 0);
  xsplit.connect(xmerge, 1, 1);
  const feed = [0, 1].map((from) => {
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 700;
    lp.Q.value = 0.5;
    const delay = ctx.createDelay(0.01);
    delay.delayTime.value = 0.0003;
    const g = ctx.createGain();
    g.gain.value = 0;
    xsplit.connect(lp, from);
    lp.connect(delay);
    delay.connect(g);
    g.connect(xmerge, 0, from === 0 ? 1 : 0);
    return g;
  });
  xmerge.connect(limiter);
  limiter.connect(volume);
  volume.connect(ctx.destination);

  // Loudness meters: K-weighting (high-pass ~38 Hz + high shelf +4 dB @ 1.68 kHz), per channel.
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 38;
  hp.Q.value = 0.5;
  const shelf = ctx.createBiquadFilter();
  shelf.type = "highshelf";
  shelf.frequency.value = 1681;
  shelf.gain.value = 4;
  const mSplit = ctx.createChannelSplitter(2);
  const meters = [ctx.createAnalyser(), ctx.createAnalyser()];
  meters.forEach((m) => (m.fftSize = 8192));
  input.connect(hp);
  hp.connect(shelf);
  shelf.connect(mSplit);
  mSplit.connect(meters[0], 0);
  mSplit.connect(meters[1], 1);

  const g: Graph = { ctx, input, norm, fade, preamp, corr, corrGain, eq, mid, side, limiter, volume, meters, feed, tailIn, tailNorm, tailFade, probeMain, probeTail };
  audioStore.set({
    sampleRate: ctx.sampleRate,
    channels: ctx.destination.maxChannelCount,
    outputLatencyMs: Math.round(((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000),
  });
  return g;
}

function ensureGraph(): Graph | null {
  if (graph) return graph;
  try {
    graph = build();
    applyAll();
    void routeOutput();
    startMeter();
    return graph;
  } catch (err) {
    console.error("[orchard] audio engine couldn't start", err);
    audioStore.set({ status: "unavailable" });
    return null;
  }
}

function connect(el: HTMLMediaElement): void {
  const s = audioStore.get();
  applyElementSettings(el);
  if (!s.settings.engine || s.reason || connected.has(el) || el.dataset.orchardDirect === "1" || el.dataset.orchardDeck === "1") return;
  const g = ensureGraph();
  if (!g) return;
  try {
    const src = g.ctx.createMediaElementSource(el);
    src.connect(g.input);
    connected.add(el);
    el.volume = 1; // volume now lives in the engine (after the loudness meter)
    audioStore.set({ status: "active" });
    applyVolume();
    watchForSilence(el);
    el.addEventListener("play", () => void g.ctx.resume());
    void g.ctx.resume();
  } catch (err) {
    console.warn("[orchard] couldn't route audio through the engine", err);
  }
}

/** Loudest sample the engine hears right now (0 = silence, -1 = no engine). */
export function enginePeak(): number {
  if (!graph) return -1;
  const buf = new Float32Array(2048);
  let peak = 0;
  for (const m of [...graph.meters, ...(slots?.a.meters ?? []), ...(slots?.b.meters ?? [])]) {
    m.getFloatTimeDomainData(buf);
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
  }
  return peak;
}

/** Is this element's sound going through the engine? */
export const engineRoutes = (el: HTMLMediaElement) => connected.has(el);

/** Is Orchard's engine handling the audio right now? */
export const engineActive = () => !!graph && audioStore.get().status === "active";

// ---------------------------------------------------------------------------
// Settings -> nodes
// ---------------------------------------------------------------------------

const now = () => graph?.ctx.currentTime ?? 0;

function apply(patch: Partial<AudioSettings>): void {
  const s = audioStore.get().settings;
  if ("engine" in patch) {
    // Routing can't be undone without reloading the page (Web Audio limitation).
    if (!s.engine && graph) {
      saveSetting("audio.reloadNeeded", true);
    }
    if (s.engine) knownMediaElements().forEach(connect);
  }
  if ("quality" in patch) applyQuality();
  if ("curve" in patch) applyVolume();
  if ("speed" in patch || "keepPitch" in patch || "speedControl" in patch) [...knownMediaElements(), ...slotElements].forEach(applyElementSettings);
  if (!graph) return;
  if ("eqOn" in patch || "eqGains" in patch || "eqPreset" in patch) applyEq();
  if ("correctionOn" in patch || "correction" in patch) applyCorrection();
  if ("width" in patch || "crossfeed" in patch) applyWidth();
  if ("normalize" in patch || "target" in patch) applyNorm(0.4);
}

function applyCorrection(): void {
  if (!graph) return;
  const s = audioStore.get().settings;
  const p = s.correctionOn ? s.correction : null;
  graph.corr.forEach((b, i) => {
    const f = p?.filters[i];
    b.type = !f ? "peaking" : f.type === "LSC" ? "lowshelf" : f.type === "HSC" ? "highshelf" : "peaking";
    b.frequency.setValueAtTime(f?.fc ?? 1000, now());
    b.Q.setValueAtTime(f?.q ?? 1, now());
    b.gain.setTargetAtTime(f?.gain ?? 0, now(), 0.03);
  });
  graph.corrGain.gain.setTargetAtTime(dbToGain(p?.preamp ?? 0), now(), 0.03);
}

function applyAll(): void {
  applyCorrection();
  applyEq();
  applyWidth();
  applyNorm(0);
  applyVolume();
}

function applyEq(): void {
  if (!graph) return;
  const s = audioStore.get().settings;
  const gains = s.eqOn ? s.eqGains : EQ_PRESETS.Flat;
  graph.eq.forEach((b, i) => b.gain.setTargetAtTime(gains[i] ?? 0, now(), 0.03));
  graph.preamp.gain.setTargetAtTime(dbToGain(eqPreamp(gains)), now(), 0.03);
}

function applyWidth(): void {
  if (!graph) return;
  const w = audioStore.get().settings.width;
  graph.side[0].gain.setTargetAtTime(0.5 * w, now(), 0.03);
  graph.side[1].gain.setTargetAtTime(-0.5 * w, now(), 0.03);
  // Crossfeed up to about -6 dB (strong) on the opposite ear.
  const x = audioStore.get().settings.crossfeed;
  graph.feed.forEach((f) => f.gain.setTargetAtTime(x * 0.5, now(), 0.03));
}

/** Volume slider position (0..1), kept so the curve can be re-applied. */
let sliderVolume = loadSetting("volume", 0.8);

/** Called by the player for every volume change. */
export function applyVolume(v: number = sliderVolume): void {
  sliderVolume = v;
  const amp = volumeCurve(v, audioStore.get().settings.curve);
  try {
    if (engineActive() && graph) {
      graph.volume.gain.setTargetAtTime(amp, now(), 0.015);
      mk().volume = 1;
      localElements.forEach((el) => (el.volume = connected.has(el) ? 1 : amp));
    } else {
      mk().volume = amp;
      localElements.forEach((el) => (el.volume = amp));
    }
  } catch {
    /* MusicKit not ready */
  }
}

/** The player frames' MusicKits, so a quality change reaches them too. */
const playerKits = new Set<object>();

function setBitrate(target: object): void {
  const kit = (globalThis as unknown as { MusicKit?: { PlaybackBitrate?: { HIGH: number; STANDARD: number } } }).MusicKit;
  const high = kit?.PlaybackBitrate?.HIGH ?? 256;
  const std = kit?.PlaybackBitrate?.STANDARD ?? 64;
  (target as { bitrate?: number }).bitrate = audioStore.get().settings.quality === "high" ? high : std;
}

export function applyKitQuality(kit: object): void {
  playerKits.add(kit);
  try {
    setBitrate(kit);
  } catch (err) {
    console.warn("[orchard] couldn't set a player's bitrate", err);
  }
}

export function applyQuality(): void {
  playerKits.forEach(applyKitQuality);
  try {
    setBitrate(mk());
  } catch (err) {
    console.warn("[orchard] couldn't set bitrate", err);
  }
}

function applyElementSettings(el: HTMLMediaElement): void {
  const s = audioStore.get().settings;
  const rate = s.speedControl ? s.speed : 1;
  try {
    if (Math.abs(el.playbackRate - rate) > 0.001) el.playbackRate = rate;
    el.preservesPitch = s.keepPitch;
  } catch {
    /* ignore */
  }
}

async function routeOutput(): Promise<void> {
  const ctx = graph?.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | undefined;
  if (!ctx?.setSinkId) return;
  const id = outputStore.get().deviceId;
  try {
    await ctx.setSinkId(id === "default" ? "" : id);
  } catch (err) {
    console.warn("[orchard] couldn't switch the engine's output device", err);
  }
}

// ---------------------------------------------------------------------------
// Loudness normalization
// ---------------------------------------------------------------------------

// Measured loudness per song, most recently played last (Map order), so the
// songs dropped past the limit are the ones not heard for longest. Lives in
// IndexedDB: as a localStorage entry it was rewritten every 15 s into the
// quota music.apple.com shares with Apple's own data.
const LOUDNESS_KEY = "audio.loudness"; // old localStorage copy (migrated)
const LOUDNESS_DB_KEY = "audio.loudness.v2";
const LOUDNESS_MAX = 4000;
const loudnessCache = new Map<string, number>();
let loudnessDirty = false;

/** Mark a song as just used (moves it to the "keep" end). */
function touchLoudness(id: string, value: number): void {
  loudnessCache.delete(id);
  loudnessCache.set(id, value);
  for (const k of loudnessCache.keys()) {
    if (loudnessCache.size <= LOUDNESS_MAX) break;
    loudnessCache.delete(k);
  }
}

function loadLoudness(): void {
  const legacy = loadSetting<Record<string, number> | null>(LOUDNESS_KEY, null);
  void cacheGet<[string, number][]>(LOUDNESS_DB_KEY).then((stored) => {
    // Stored first (oldest), then the old localStorage copy, then anything measured since startup.
    const fresh = [...loudnessCache];
    loudnessCache.clear();
    for (const [k, v] of stored ?? []) loudnessCache.set(k, v);
    if (legacy) for (const [k, v] of Object.entries(legacy)) touchLoudness(k, v);
    for (const [k, v] of fresh) touchLoudness(k, v);
    if (legacy) {
      void cacheSet(LOUDNESS_DB_KEY, [...loudnessCache]).then(() => {
        try {
          localStorage.removeItem(`orchard.${LOUDNESS_KEY}`);
        } catch {
          /* ignore */
        }
      });
    }
    // The players' songs may be in there.
    if (slots) {
      for (const s of [slots.a, slots.b]) {
        const v = s.song ? loudnessCache.get(s.song) : undefined;
        if (v !== undefined && s.loudness === null) {
          s.loudness = s.prior = v;
          applySlotNorm(s, 0.3);
        }
      }
    }
    // The song that's already playing may be in there.
    const known = songId ? loudnessCache.get(songId) : undefined;
    if (known !== undefined && audioStore.get().loudness === null) {
      audioStore.set({ loudness: known });
      applyNorm(0.3);
    }
  });
}

function saveLoudness(): void {
  if (!loudnessDirty) return;
  loudnessDirty = false;
  void cacheSet(LOUDNESS_DB_KEY, [...loudnessCache]);
}

let blocks: number[] = [];
let subBlocks: number[] = [];
let songId: string | null = null;
let lastSaved = 0;
/** Gain carried over when a song hasn't been measured yet. */
let carryDb = 0;

function rememberLoudness(): void {
  const s = audioStore.get();
  if (!songId || s.loudness === null || blocks.length < 50) return;
  touchLoudness(songId, Math.round(s.loudness * 10) / 10);
  loudnessDirty = true;
  saveLoudness();
}

/** New song: start from its remembered loudness, or the last song's gain. */
export function onTrackChange(id: string | null): void {
  if (engineDriven) return; // the Mixer is told per player (slotSetSong)
  // MusicKit can report the same song as "changed" again (metadata filling in);
  // treating that as a new song cancelled a fade in progress. A song that
  // restarts after fading out (repeat one) still gets its fade-in.
  if (id && id === songId && !fadingOut) return;
  if ((xf.phase === "preparing" || xf.phase === "ready") && xf.song !== id) abortOverlap();
  rememberLoudness();
  songId = id;
  blocks = [];
  subBlocks = [];
  const known = id ? loudnessCache.get(id) : undefined;
  if (id && known !== undefined) {
    touchLoudness(id, known);
    loudnessDirty = true;
  }
  audioStore.set({ loudness: known ?? null });
  applyNorm(known !== undefined ? 0.05 : 0.3);
  fadeIn();
}

function applyNorm(tau: number): void {
  if (!graph) return;
  if (engineDriven) {
    if (slots) [slots.a, slots.b].forEach((slot) => applySlotNorm(slot, tau));
    return;
  }
  const s = audioStore.get();
  const db = normDb(s.settings.normalize, s.settings.target, s.loudness, carryDb);
  if (s.loudness !== null) carryDb = db;
  audioStore.set({ gainDb: Math.round(db * 10) / 10 });
  graph.norm.gain.setTargetAtTime(dbToGain(db), now(), Math.max(0.01, tau));
}

let meterTimer: ReturnType<typeof setInterval> | undefined;
let playingTicks = 0;
function startMeter(): void {
  clearInterval(meterTimer);
  const buf = new Float32Array(8192);
  let tick = 0;
  meterTimer = setInterval(() => {
    const g = graph;
    if (!g || engineDriven) return; // the players have their own meter loop
    let playing = false;
    playing = transport.isPlaying();
    if (!playing || g.ctx.state !== "running") {
      playingTicks = 0;
      return;
    }
    // Safety net: a new song's fade-in normally starts on the "playing" event
    // (ensureAudible). If that was missed, start it once playback is steady,
    // so a song can never stay silent.
    if (fadeInPending && ++playingTicks >= 2) startFadeIn();
    // Nothing uses the meter (normalization, song fades, silence trimming): skip the work.
    const s = audioStore.get().settings;
    if (!s.normalize && !s.trimSilence && !fadesHere()) return;
    // Mean square of the last 100 ms on each channel.
    const n = Math.min(buf.length, Math.round(g.ctx.sampleRate * 0.1));
    let sum = 0;
    for (const m of g.meters) {
      m.getFloatTimeDomainData(buf);
      let acc = 0;
      for (let i = buf.length - n; i < buf.length; i++) acc += buf[i] * buf[i];
      sum += acc / n;
    }
    subBlocks.push(sum);
    if (subBlocks.length > 4) subBlocks.shift();
    transitionTick(blockLoudness(sum));
    // 400 ms blocks with 75% overlap.
    if (subBlocks.length === 4) blocks.push(subBlocks.reduce((a, b) => a + b, 0) / 4);
    if (blocks.length > 3000) blocks.splice(0, blocks.length - 3000);
    if (++tick % 10 === 0) {
      const measured = integratedLoudness(blocks, 25);
      if (measured !== null) {
        // Blend with what we remembered so the gain doesn't jump around early on.
        const remembered = songId ? loudnessCache.get(songId) : undefined;
        audioStore.set({ loudness: blendLoudness(remembered, measured, blocks.length) });
        applyNorm(remembered !== undefined ? 3 : 1.5);
      }
      if (Date.now() - lastSaved > 15_000) {
        lastSaved = Date.now();
        rememberLoudness();
      }
    }
    void blockLoudness; // (kept for debugging in the console)
  }, 100);
}

// ---------------------------------------------------------------------------
// Fades: between songs, and smooth pause/skip
// ---------------------------------------------------------------------------

let fadingOut = false;
/** A new song is waiting (silent) for its first sound to start the fade-in. */
let fadeInPending = false;
/** AudioContext time the running fade-in ends (nothing may snap the level up before then). */
let fadeInUntil = 0;

/** Length of the pending fade-in, decided at the song change. */
let pendingFadeIn = 0;
/**
 * The long fade-in follows a song that faded out (an automatic transition).
 * A song you picked or skipped to starts with the short smooth-skip fade, so
 * pressing Next never feels sluggish.
 */
const fadeInSeconds = (afterFadeOut: boolean) => {
  const s = audioStore.get().settings;
  return afterFadeOut && fadesHere() ? Math.min(3, s.fade / 2) : s.smoothSkip ? 0.25 : 0;
};

/**
 * New song: hold it silent until it actually starts playing, then fade in.
 * (Starting the fade-in at the song change lost it: the new song is still
 * loading then, often for a second or more, so the fade ran in silence and
 * the song came in at full volume.)
 */
function fadeIn(): void {
  if (!graph) return;
  const t = now();
  const mixing = xf.phase === "mixing" && !xf.nextStarted;
  // Only a song that comes in after the sound was faded down gets a fade-in:
  // after a song fade-out, the quick fade of Next/Previous/pause, or a
  // crossfade. A song that simply follows the last one keeps the level as it
  // is: dropping it to silence here and fading back in cut into the new
  // song's first moments (the "hiccup" between songs), because its sound is
  // often already playing by the time the song change is reported.
  const fadedDown = fadingOut || mixing || graph.fade.gain.value < 0.5;
  pendingFadeIn = fadeInSeconds(fadingOut);
  fadingOut = false;
  quietMs = 0;
  fadeInUntil = 0;
  if (!fadedDown) {
    fadeInPending = false;
    return;
  }
  graph.fade.gain.cancelScheduledValues(t);
  // True crossfade: the old song is still sounding on the second player; the new one comes in over the whole crossfade.
  if (mixing) pendingFadeIn = audioStore.get().settings.fade;
  if (!pendingFadeIn) {
    fadeInPending = false;
    graph.fade.gain.setValueAtTime(1, t);
    return;
  }
  fadeInPending = true;
  graph.fade.gain.setValueAtTime(0.0001, t);
}

/** The new song is playing: run its fade-in now. */
function startFadeIn(): void {
  if (!graph || !fadeInPending) return;
  fadeInPending = false;
  // The next song is playing: the old one starts fading out on the second player now.
  if (xf.phase === "mixing" && !xf.nextStarted) {
    xf.nextStarted = true;
    startTailFade();
  }
  const dur = pendingFadeIn;
  const t = now();
  graph.fade.gain.cancelScheduledValues(t);
  if (!dur) {
    graph.fade.gain.setValueAtTime(1, t);
    return;
  }
  graph.fade.gain.setValueCurveAtTime(fadeCurve(audioStore.get().settings.fadeCurve, 0.0001, 1), t, dur);
  fadeInUntil = t + dur;
}

/** Where "what's playing" comes from: MusicKit, or Orchard's local-file player. */
export type Transport = {
  time(): { time: number; duration: number } | null;
  isPlaying(): boolean;
  hasNext(): boolean;
  skip(): void;
  /** The element playing right now (to check it goes through the engine). */
  element?(): HTMLMediaElement | null;
  /** What the second player should load to take over the song's ending (true crossfades). */
  crossfadeSource?(): DeckSource | null;
};

/** The media element MusicKit is playing through (not the local player's, not the second player's). */
const appleElement = () => knownMediaElements().find((e) => !e.paused && !localElements.has(e) && e.dataset.orchardDeck !== "1") ?? null;

const appleTransport: Transport = {
  time() {
    try {
      const m = mk();
      const duration = m.currentPlaybackDuration;
      const el = appleElement();
      const t = el && Math.abs(el.currentTime - m.currentPlaybackTime) < 2 ? el.currentTime : m.currentPlaybackTime;
      return duration ? { time: t, duration } : null;
    } catch {
      return null;
    }
  },
  isPlaying() {
    try {
      return mk().isPlaying;
    } catch {
      return false;
    }
  },
  hasNext() {
    try {
      const m = mk();
      return (m.queue?.position ?? 0) < (m.queue?.length ?? 0) - 1;
    } catch {
      return false;
    }
  },
  skip() {
    transitionHooks.beforeSkip();
    void mk()
      .skipToNextItem()
      .catch(() => {});
  },
  element: appleElement,
  crossfadeSource() {
    try {
      const ids = deckIds(mk().nowPlayingItem);
      return ids.length ? { kind: "apple", id: ids[0], ids } : null;
    } catch {
      return null;
    }
  },
};
let transport: Transport = appleTransport;
/** Apple playback position, precise when the media element can be read (MusicKit reports whole seconds). */
export const applePlaybackTime = () => appleTransport.time();
/** The player hooks in here so early advances (crossfade, trimmed silence) keep the play button steady. */
export const transitionHooks = {
  beforeSkip: () => {},
  /** Why the songs can't overlap right now (repeat one, sleep timer...), or null. */
  overlapBlocked: (): string | null => null,
};
/** Elements owned by the local-file player (their volume is ours to set). */
const localElements = new Set<HTMLMediaElement>();
export function setTransport(t: Transport | null, el?: HTMLMediaElement): void {
  transport = t ?? appleTransport;
  if (el) localElements.add(el);
  applyVolume();
}

// What's playing: an album, a playlist... (set by the player), for "fade only on albums".
let playContext = "other";
/** What's playing and the last song fade, for the live readout in Settings. */
export const fadeStatusStore = createStore({
  context: "other",
  lastFadeAt: 0,
  lastFadeSeconds: 0,
  lastNoFade: "",
  /** How the last song change was mixed: overlapping (true crossfade) or fade out, then in. */
  lastMode: "" as "" | "overlap" | "fade",
  /** Why the last song couldn't overlap (it faded out, then in, instead). */
  overlapIssue: "",
});
export function setPlayContext(kind: string): void {
  playContext = kind;
  fadeStatusStore.set({ context: kind });
}
/** Are song-to-song fades on for what's playing now? */
function fadesHere(): boolean {
  const s = audioStore.get().settings;
  return s.fade > 0 && s.fadeContexts.includes(playContext);
}

/**
 * MusicKit's time updates. Song fades are also checked here, not only in the
 * meter loop, so they can't be missed if that loop isn't running.
 */
export function onTime(_time: number, _duration: number): void {
  if (graph && !engineDriven && transport === appleTransport) transitionTick();
}

let advancedFor: string | null = null;
let quietMs = 0;
/** Song we already explained "no fade" for (once per song, in the console). */
let explainedFor: string | null = null;

const preciseTime = () => transport.time();
const hasNext = () => transport.hasNext();

function advance(reason: string): void {
  if (!songId || advancedFor === songId || !hasNext()) return;
  advancedFor = songId;
  console.info(`[orchard] transition: next song early (${reason})`);
  if (transport !== appleTransport) transitionHooks.beforeSkip();
  transport.skip();
}

/** End-of-song handling: fade out (only where enabled) and skip trailing silence (meter loop only: `level`). */
function transitionTick(level?: number): void {
  const g = graph;
  const pt = preciseTime();
  if (!g || !pt) return;
  const s = audioStore.get().settings;
  const left = pt.duration - pt.time;
  const fading = fadesHere() && pt.duration >= s.fade * 3;
  const t = now();

  // True crossfade: line up the second player in time (it then does the switch itself).
  if (fading && xf.phase === "idle" && songId && xf.noOverlapFor !== songId && canStartPrepare(left, s.fade) && transport.isPlaying() && Date.now() > xf.holdUntil) {
    const why = overlapBlocked();
    if (!why) void prepareOverlap(songId);
    else {
      xf.noOverlapFor = songId;
      console.info(`[orchard] crossfade: songs won't overlap this time: ${why}`);
      fadeStatusStore.set({ overlapIssue: why });
    }
  }
  const overlapping = xf.phase !== "idle" && xf.song === songId;

  if (fading && left <= s.fade && left > 0.15 && !fadingOut && !overlapping) {
    fadingOut = true;
    fadeInPending = false;
    fadeInUntil = 0;
    console.info(`[orchard] transition: fading out the last ${left.toFixed(1)}s (${playContext}, ${s.fadeCurve})`);
    fadeStatusStore.set({ lastFadeAt: Date.now(), lastFadeSeconds: Math.round(left * 10) / 10, lastNoFade: "", lastMode: "fade" });
    const from = Math.max(0.0001, g.fade.gain.value || 1);
    g.fade.gain.cancelScheduledValues(t);
    g.fade.gain.setValueCurveAtTime(fadeCurve(s.fadeCurve, from, 0.0001), t, Math.max(0.05, left - 0.1));
  } else if (fadingOut && left > s.fade + 0.75) {
    // Seeked back out of the fade.
    fadingOut = false;
    g.fade.gain.cancelScheduledValues(t);
    g.fade.gain.setTargetAtTime(1, t, 0.05);
  }
  // A faded-out song can hand over a moment early, so the next one starts without a gap.
  if (fadingOut && left <= 0.3) advance("fade finished");

  // Fades are set but this song won't fade: say why, once (console + Settings readout).
  if (s.fade > 0 && !fading && !fadingOut && left <= s.fade + 1 && left > 0 && songId && explainedFor !== songId) {
    explainedFor = songId;
    const why = !s.fadeContexts.includes(playContext)
      ? `fades are off for "${playContext}" (on for: ${s.fadeContexts.join(", ") || "nothing"})`
      : `the song is shorter than ${s.fade * 3}s`;
    console.info(`[orchard] transition: no fade for this song: ${why}`);
    fadeStatusStore.set({ lastNoFade: why });
  }
  if (level === undefined) return;

  // Trailing silence: near the end, ~1.5 s below -55 LUFS -> move on.
  if (s.trimSilence && left < 25 && left > 1.5 && pt.time > 30) {
    quietMs = level < -55 ? quietMs + 100 : 0;
    if (quietMs >= 1500) advance("silent ending");
  } else quietMs = 0;
}

// ---------------------------------------------------------------------------
// True crossfades: a second player takes over the old song's ending
// ---------------------------------------------------------------------------
//
// MusicKit plays one song at a time. So PREP_SECONDS before the crossfade, a
// second player (state/deck.ts) loads the song that's playing and lines up
// with it to within a few milliseconds, silently. At the crossfade point the
// sound switches over to it (same song, same spot), the main player moves on
// to the next song and fades it in, and the second player fades the old
// song's ending out. Both go through this engine (EQ, normalization...).
// If anything doesn't line up in time, the song fades out, then in, as before.

const xf = {
  phase: "idle" as "idle" | "preparing" | "ready" | "mixing",
  /** The song handed to (or being lined up on) the second player. */
  song: null as string | null,
  deck: null as Deck | null,
  /** Bumped to cancel a running line-up. */
  run: 0,
  triesFor: null as string | null,
  tries: 0,
  /** Song that fades out, then in (overlap didn't work or isn't allowed). */
  noOverlapFor: null as string | null,
  nextStarted: false,
  tailFading: false,
  timer: undefined as ReturnType<typeof setTimeout> | undefined,
  lastOffset: null as number | null,
  /** No new line-up before this (Date.now): right after a pause or skip. */
  holdUntil: 0,
};

const deckConnected = new WeakSet<HTMLMediaElement>();
/** Each element the second player plays through goes into the tail of the engine. */
function connectDeck(el: HTMLMediaElement): void {
  const g = ensureGraph();
  if (!g || deckConnected.has(el)) return;
  try {
    g.ctx.createMediaElementSource(el).connect(g.tailIn);
    deckConnected.add(el);
    el.volume = 1;
  } catch (err) {
    console.warn("[orchard] crossfade: couldn't route the second player through the engine", err);
  }
}

function overlapBlocked(): string | null {
  const s = audioStore.get().settings;
  if (!s.overlap) return "“Overlap songs” is off";
  if (s.speedControl && s.speed !== 1) return "playback speed isn't 1×";
  if (!transport.crossfadeSource) return "this player can't overlap songs";
  const el = transport.element?.();
  if (!el || !connected.has(el)) return "this song doesn't play through Orchard Audio";
  if (!hasNext()) return "it's the last song in the queue";
  return transitionHooks.overlapBlocked();
}

function silenceTail(): void {
  if (!graph) return;
  const t = now();
  graph.tailFade.gain.cancelScheduledValues(t);
  graph.tailFade.gain.setValueAtTime(0, t);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Second player's position minus the main player's (seconds), read together. Rough: element positions jitter by tens of ms. */
function offsetNow(deck: Deck): number | null {
  const d = deck.time();
  const m = preciseTime();
  if (d === null || !m) return null;
  return d - m.time;
}

/** The rough offset averaged over ~0.2 s (smooths out the jitter). */
async function roughOffset(deck: Deck, stale: () => boolean): Promise<number | null> {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < 5; i++) {
    const off = offsetNow(deck);
    if (off !== null) {
      sum += off;
      n++;
    }
    await pause(40);
    if (stale()) return null;
  }
  return n >= 3 ? sum / n : null;
}

/**
 * The exact offset, from the sound of both players (see measureLag). A few
 * readings, as one can straddle an audio block; the middle one counts.
 * Null when the sound can't tell (silence, or no clear match).
 */
async function exactOffset(around: number, stale: () => boolean): Promise<number | null> {
  const g = graph;
  if (!g) return null;
  const a = new Float32Array(g.probeMain.fftSize);
  const b = new Float32Array(g.probeTail.fftSize);
  const got: number[] = [];
  for (let i = 0; i < 5; i++) {
    g.probeMain.getFloatTimeDomainData(a);
    g.probeTail.getFloatTimeDomainData(b);
    const r = measureLag(a, b, g.ctx.sampleRate, MEASURE_RANGE, around);
    if (r) got.push(r.lag);
    await pause(45);
    if (stale()) return null;
  }
  if (got.length < 3) return null;
  got.sort((x, y) => x - y);
  return got[got.length >> 1];
}

/** Stop lining up (song changed, paused, seeked). `giveUp`: this song fades out, then in, instead. */
function abortOverlap(giveUp = false): void {
  xf.run++;
  clearTimeout(xf.timer);
  if (giveUp) xf.noOverlapFor = xf.song;
  xf.phase = "idle";
  xf.song = null;
  silenceTail();
  xf.deck?.stop();
}

async function prepareOverlap(id: string): Promise<void> {
  const run = ++xf.run;
  if (xf.triesFor !== id) {
    xf.triesFor = id;
    xf.tries = 0;
  }
  xf.tries++;
  xf.phase = "preparing";
  xf.song = id;
  xf.nextStarted = false;
  xf.tailFading = false;
  xf.lastOffset = null;
  const stale = () => run !== xf.run;
  const fail = (why: string) => {
    if (stale()) return;
    console.info(`[orchard] crossfade: couldn't overlap this song (${why}); it will fade out, then in`);
    fadeStatusStore.set({ overlapIssue: why });
    abortOverlap(true);
  };
  try {
    const src = transport.crossfadeSource?.();
    if (!src) return fail("no way to load this song on the second player");
    const deck = src.kind === "apple" ? await appleDeck() : fileDeck();
    if (stale()) return;
    xf.deck = deck;
    silenceTail();
    const base = transport.element?.()?.playbackRate || 1;
    let lead = deck.kind === "apple" ? 0.4 : 0.05;
    const start = preciseTime();
    if (!start) return fail("the song's position isn't known");
    await deck.start(src, start.time + lead);
    // Coarse: seek until it lands close (seeking takes a moment, so aim ahead).
    for (let i = 0; ; i++) {
      await pause(150);
      if (stale()) return;
      if (!transport.isPlaying()) return abortOverlap();
      const off = await roughOffset(deck, stale);
      if (stale()) return;
      if (off === null) return fail("the second player stopped");
      if (Math.abs(off) <= COARSE_LIMIT) break;
      if (i >= 3) return fail(`it stayed ${Math.round(off * 1000)} ms off`);
      lead = nextLead(lead, off);
      const at = preciseTime();
      if (!at) return fail("the song's position isn't known");
      await deck.seek(at.time + lead);
    }
    // Fine: measure the gap from the sound itself, close it with a short change
    // of speed, measure again. Once in step, re-check now and then until the switch.
    let inStep = false;
    let checkedAt = 0;
    for (;;) {
      if (stale()) return;
      if (!transport.isPlaying()) {
        // Paused while lining up: try again when playing resumes (if there's still time).
        if (xf.tries >= 3) return fail("paused or interrupted too often");
        return abortOverlap();
      }
      const pt = preciseTime();
      const rough = offsetNow(deck);
      if (!pt || rough === null) return fail("the second player stopped");
      if (Math.abs(rough) > 1) {
        // You seeked: start over (if there's still time).
        if (xf.tries >= 3) return fail("the song jumped too often");
        return abortOverlap();
      }
      const fade = audioStore.get().settings.fade;
      if (pt.duration - pt.time <= fade) {
        if (inStep) return swapToDeck(deck, base);
        return fail(xf.lastOffset === null ? "couldn't measure the gap in time (quiet ending?)" : `not lined up in time (${Math.round(xf.lastOffset * 1000)} ms off)`);
      }
      if (inStep && Date.now() - checkedAt < 2000) {
        await pause(80);
        continue;
      }
      const exact = await exactOffset(xf.lastOffset ?? rough, stale);
      if (stale()) return;
      checkedAt = Date.now();
      if (exact === null) {
        // Quiet passage (or no clear match yet): try again shortly.
        await pause(150);
        continue;
      }
      xf.lastOffset = exact;
      inStep = Math.abs(exact) <= ALIGN_TOLERANCE;
      xf.phase = inStep ? "ready" : "preparing";
      if (inStep) continue;
      const fix = speedCorrection(exact, base);
      deck.setRate(fix.rate);
      await pause(fix.seconds * 1000);
      deck.setRate(base);
      await pause(250); // let the new speed settle before measuring again
    }
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

/** The switch: the old song's sound moves to the second player, and the main player moves on. */
function swapToDeck(deck: Deck, base: number): void {
  const g = graph;
  if (!g) return;
  const s = audioStore.get().settings;
  const t = now();
  xf.phase = "mixing";
  xf.nextStarted = false;
  xf.tailFading = false;
  deck.setRate(base);
  // Same loudness gain as the main player had for this song.
  g.tailNorm.gain.cancelScheduledValues(t);
  g.tailNorm.gain.setValueAtTime(g.norm.gain.value, t);
  const level = Math.max(0.0001, g.fade.gain.value);
  g.fade.gain.cancelScheduledValues(t);
  g.fade.gain.setValueAtTime(level, t);
  g.fade.gain.linearRampToValueAtTime(0.0001, t + SWAP_SECONDS);
  g.tailFade.gain.cancelScheduledValues(t);
  g.tailFade.gain.setValueAtTime(0, t);
  g.tailFade.gain.linearRampToValueAtTime(level, t + SWAP_SECONDS);
  const ms = Math.round((xf.lastOffset ?? 0) * 10000) / 10;
  console.info(`[orchard] crossfade: overlapping the next song (${s.fade}s, ${playContext}, second player ${ms} ms off)`);
  fadeStatusStore.set({ lastFadeAt: Date.now(), lastFadeSeconds: s.fade, lastNoFade: "", lastMode: "overlap", overlapIssue: "" });
  setTimeout(() => advance("crossfade"), SWAP_SECONDS * 1000 + 10);
  // The old song fades out once the next one is actually playing (or after 2.5 s at the latest).
  clearTimeout(xf.timer);
  xf.timer = setTimeout(startTailFade, 2500);
}

function startTailFade(): void {
  clearTimeout(xf.timer);
  const g = graph;
  const deck = xf.deck;
  if (!g || !deck || xf.phase !== "mixing" || xf.tailFading) return;
  xf.tailFading = true;
  const s = audioStore.get().settings;
  const at = deck.time();
  const dur = tailFadeSeconds(s.fade, at === null ? 0 : deck.duration() - at);
  const t = now();
  const from = Math.max(0.0001, g.tailFade.gain.value);
  g.tailFade.gain.cancelScheduledValues(t);
  g.tailFade.gain.setValueCurveAtTime(fadeCurve(s.fadeCurve, from, 0.0001), t, dur);
  xf.timer = setTimeout(() => endOverlap(), dur * 1000 + 150);
}

/** The old song is done (or you paused/skipped): stop the second player. */
function endOverlap(ms = 0): void {
  clearTimeout(xf.timer);
  xf.run++;
  const g = graph;
  const deck = xf.deck;
  xf.phase = "idle";
  xf.song = null;
  xf.tailFading = false;
  if (g && ms > 0) {
    const t = now();
    g.tailFade.gain.cancelScheduledValues(t);
    g.tailFade.gain.setValueAtTime(Math.max(0.0001, g.tailFade.gain.value), t);
    g.tailFade.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  }
  setTimeout(() => {
    // Unless a new line-up started meanwhile (it owns the second player now).
    if (xf.phase !== "idle") return;
    silenceTail();
    deck?.stop();
  }, ms);
}

void PREP_SECONDS; // (documented in lib/crossfade.ts; canStartPrepare uses it)

/** Fade out quickly (for pause/skip); resolves when silent. */
export function fadeOutQuick(ms = 180): Promise<void> {
  if (engineDriven) return Promise.resolve(); // the Conductor does its own fades
  // You paused or skipped: the second player stops too (and doesn't start again while the pause fade runs).
  xf.holdUntil = Date.now() + ms + 800;
  if (xf.phase === "mixing") endOverlap(ms);
  else if (xf.phase !== "idle") abortOverlap();
  if (!engineActive() || !graph || !audioStore.get().settings.smoothSkip) return Promise.resolve();
  const t = now();
  fadeInUntil = 0;
  graph.fade.gain.cancelScheduledValues(t);
  graph.fade.gain.setValueAtTime(Math.max(0.0001, graph.fade.gain.value), t);
  graph.fade.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Playback (re)started by anything. A new song starts its fade-in here; a
 * running fade-in is left alone (this used to snap it to full volume); and
 * anything still faded out from a pause comes back.
 */
export function ensureAudible(): void {
  if (!graph || fadingOut || engineDriven) return;
  if (fadeInPending) return startFadeIn();
  if (now() < fadeInUntil) return;
  if (graph.fade.gain.value < 0.5) fadeBack();
}

/** Bring the sound back after a quick fade (resume). */
export function fadeBack(ms = 220): void {
  if (!graph || engineDriven) return;
  // Resumed while a new song was still waiting for its fade-in: fade it in now.
  if (fadeInPending) return startFadeIn();
  if (graph.fade.gain.value >= 0.5) return;
  const t = now();
  graph.fade.gain.cancelScheduledValues(t);
  graph.fade.gain.setValueAtTime(0.0001, t);
  graph.fade.gain.exponentialRampToValueAtTime(1, t + ms / 1000);
}

// ---------------------------------------------------------------------------
// The two-player engine: a level and a loudness gain for each player
// ---------------------------------------------------------------------------
//
//   player a ─► input ─┬─► normalize ─► fade ─┬─► correction ─► … (as above)
//   player b ─► …      └─► K-weighting ─► meters
//
// The Conductor (engine/) decides what plays and fades; engine/mixer.ts is its
// way in. The nodes are only made once the engine is used.

type Slot = {
  input: GainNode;
  norm: GainNode;
  /** DJ-style transitions; flat the rest of the time. */
  bass: BiquadFilterNode;
  air: BiquadFilterNode;
  fade: GainNode;
  meters: AnalyserNode[];
  elements: Set<HTMLMediaElement>;
  /** Only this element may be heard (a local file is playing; MusicKit's own may still be winding down). */
  solo: HTMLMediaElement | null;
  ramp: Ramp;
  song: string | null;
  loudness: number | null;
  /** What was remembered for this song when it arrived. */
  prior: number | undefined;
  /** 400 ms blocks of this song only, heard while the slot was audible. */
  blocks: number[];
  subBlocks: number[];
  /** The last 400 ms, heard or not (trailing-silence checks). */
  recent: number[];
};

let slots: Record<SlotId, Slot> | null = null;
let liveSlot: SlotId = "a";
let engineDriven = false;
/** Elements of the player frames (the page's media hooks don't see them). */
const slotElements = new Set<HTMLMediaElement>();

const AIR_OPEN = 20_000;

function buildSlot(g: Graph): Slot {
  const { ctx } = g;
  const input = ctx.createGain();
  const norm = ctx.createGain();
  const fade = ctx.createGain();
  fade.gain.value = 0; // silent until the Conductor fades it up
  const bass = ctx.createBiquadFilter();
  bass.type = "lowshelf";
  bass.frequency.value = 180;
  bass.gain.value = 0;
  const air = ctx.createBiquadFilter();
  air.type = "lowpass";
  air.Q.value = -3; // (dB) no bump at the cutoff
  air.frequency.value = AIR_OPEN;
  input.connect(norm);
  norm.connect(bass); // (the low-pass joins in only while a song is leaving)
  bass.connect(fade);
  fade.connect(g.corrGain);
  // K-weighting, as for the main meters.
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 38;
  hp.Q.value = 0.5;
  const shelf = ctx.createBiquadFilter();
  shelf.type = "highshelf";
  shelf.frequency.value = 1681;
  shelf.gain.value = 4;
  const split = ctx.createChannelSplitter(2);
  const meters = [ctx.createAnalyser(), ctx.createAnalyser()];
  meters.forEach((m) => (m.fftSize = 8192));
  input.connect(hp);
  hp.connect(shelf);
  shelf.connect(split);
  split.connect(meters[0], 0);
  split.connect(meters[1], 1);
  return { input, norm, bass, air, fade, meters, elements: new Set(), solo: null, ramp: flatRamp(0), song: null, loudness: null, prior: undefined, blocks: [], subBlocks: [], recent: [] };
}

/** The players' nodes, or null when Orchard Audio is off or can't run. */
export function startSlots(): boolean {
  const s = audioStore.get();
  if (!s.settings.engine || s.reason) return false;
  const g = ensureGraph();
  if (!g) return false;
  slots ??= { a: buildSlot(g), b: buildSlot(g) };
  return true;
}

export function resumeEngine(): void {
  void graph?.ctx.resume();
}

const applySolo = (slot: Slot) => slot.elements.forEach((e) => (e.muted = !!slot.solo && e !== slot.solo));
/** Let only this element of the slot be heard; null: all of them. */
export function slotSolo(id: SlotId, el: HTMLMediaElement | null): void {
  if (!slots) return;
  slots[id].solo = el;
  applySolo(slots[id]);
}

/** A player frame's media element, before it makes a sound. False: it can't go through the engine. */
export function connectSlotElement(id: SlotId, el: HTMLMediaElement): boolean {
  applyElementSettings(el);
  resumeEngine();
  if (slots?.[id].elements.has(el)) {
    applySolo(slots[id]);
    return true;
  }
  if (!startSlots() || !graph || !slots) return false;
  const slot = slots[id];
  try {
    graph.ctx.createMediaElementSource(el).connect(slot.input);
  } catch (err) {
    console.warn("[orchard] couldn't route a player through the engine", err);
    return false;
  }
  slot.elements.add(el);
  slotElements.add(el);
  applySolo(slot);
  connected.add(el);
  el.volume = 1;
  audioStore.set({ status: "active" });
  applyVolume();
  watchForSilence(el, () => slot.song);
  el.addEventListener("play", () => {
    resumeEngine();
    applyElementSettings(el); // loading a new source resets the speed
    startSlotMeter();
  });
  el.addEventListener("loadedmetadata", () => applyElementSettings(el));
  return true;
}

function applySlotNorm(slot: Slot, tau: number): void {
  const s = audioStore.get().settings;
  const db = normDb(s.normalize, s.target, slot.loudness, carryDb);
  const t = now();
  const gain = slot.norm.gain;
  gain.cancelScheduledValues(t);
  // Unheard: take the value at once. Heard: move there smoothly.
  if (tau <= 0 || levelAt(slot.ramp, t) <= 0) gain.setValueAtTime(dbToGain(db), t);
  else gain.setTargetAtTime(dbToGain(db), t, Math.max(0.01, tau));
  if (engineDriven && slots && slot === slots[liveSlot]) {
    if (slot.loudness !== null) carryDb = db;
    audioStore.set({ loudness: slot.loudness, gainDb: Math.round(db * 10) / 10 });
  }
}

/** Is the low-pass in the path? (Even wide open it isn't quite neutral, so it's taken out when it's not needed.) */
function routeAir(slot: Slot, on: boolean): void {
  slot.bass.disconnect();
  slot.air.disconnect();
  if (on) slot.bass.connect(slot.air).connect(slot.fade);
  else slot.bass.connect(slot.fade);
}

/** The tone side of a crossfade, along with its fade. Any other fade to a level puts the tone back. */
function slotTone(slot: Slot, to: number, seconds: number, mix: boolean, t: number): void {
  const { bass, air } = slot;
  const dj = mix && seconds >= 2 && audioStore.get().settings.djMix;
  if (!dj && to <= 0 && seconds > 0) return; // cut short while leaving: carry on as it sounds now, just go sooner
  const gain = bass.gain.value;
  bass.gain.cancelScheduledValues(0);
  air.frequency.cancelScheduledValues(0);
  if (dj) {
    routeAir(slot, to <= 0);
    try {
      bass.gain.setValueCurveAtTime(bassCurve(to <= 0), t, seconds);
      if (to <= 0) air.frequency.setValueCurveAtTime(airCurve(), t, seconds);
      return;
    } catch {
      bass.gain.cancelScheduledValues(0);
    }
  }
  routeAir(slot, false);
  air.frequency.setValueAtTime(AIR_OPEN, t);
  if (Math.abs(gain) < 0.01 || seconds <= 0 || slotSilent(slot, t)) return void bass.gain.setValueAtTime(0, t);
  bass.gain.setValueAtTime(gain, t);
  bass.gain.linearRampToValueAtTime(0, t + Math.max(0.1, seconds));
}
const slotSilent = (slot: Slot, t: number) => levelAt(slot.ramp, t) <= 0;

export function slotFade(id: SlotId, to: number, seconds: number, mix = false): void {
  if (!graph || !slots) return;
  const slot = slots[id];
  if (to > 0) resumeEngine();
  const t = now();
  // An unmeasured song about to be heard takes the gain carried over as of now.
  if (to > 0 && slot.loudness === null && levelAt(slot.ramp, t) <= 0) applySlotNorm(slot, 0);
  const ramp = nextRamp(slot.ramp, audioStore.get().settings.fadeCurve, to, seconds, t, mix);
  slotTone(slot, to, seconds, mix, t);
  slot.ramp = ramp;
  const gain = slot.fade.gain;
  // Everything goes: a new curve may not overlap an old one. We know where we are, so nothing jumps.
  gain.cancelScheduledValues(0);
  if (!ramp.dur) return void gain.setValueAtTime(ramp.curve[0], t);
  try {
    gain.setValueCurveAtTime(ramp.curve, t, ramp.dur);
  } catch {
    gain.setValueAtTime(ramp.curve[0], t);
    gain.linearRampToValueAtTime(ramp.curve[ramp.curve.length - 1], t + ramp.dur);
  }
}

export function slotLevel(id: SlotId): number {
  return slots ? levelAt(slots[id].ramp, now()) : 0;
}

function rememberSlot(slot: Slot): void {
  if (!slot.song || slot.loudness === null || slot.blocks.length < 50) return;
  touchLoudness(slot.song, slot.loudness);
  loudnessDirty = true;
  saveLoudness();
}

export function slotSetSong(id: SlotId, song: string | null): void {
  if (!slots) return;
  const slot = slots[id];
  if (song && song === slot.song) return;
  rememberSlot(slot);
  const known = song ? loudnessCache.get(song) : undefined;
  if (song && known !== undefined) {
    touchLoudness(song, known);
    loudnessDirty = true;
  }
  slot.song = song;
  slot.loudness = known ?? null;
  slot.prior = known;
  slot.blocks = [];
  slot.subBlocks = [];
  slot.recent = [];
  applySlotNorm(slot, 0.3);
}

export function slotSetLive(id: SlotId): void {
  liveSlot = id;
  if (slots) applySlotNorm(slots[id], 0.5);
}

const slotPlaying = (slot: Slot) => [...slot.elements].find((e) => !e.paused && !e.ended) ?? null;

export function slotLoudnessNow(id: SlotId): number | null {
  const slot = slots?.[id];
  if (!slot || slot.recent.length < 4 || !slotPlaying(slot)) return null;
  return blockLoudness(slot.recent.reduce((a, b) => a + b, 0) / slot.recent.length);
}

let slotTimer: ReturnType<typeof setInterval> | undefined;
/** Runs only while a player is playing. */
function startSlotMeter(): void {
  if (slotTimer !== undefined) return;
  const buf = new Float32Array(8192);
  let tick = 0;
  let saved = Date.now();
  slotTimer = setInterval(() => {
    const g = graph;
    if (!g || !slots) return;
    const all = [slots.a, slots.b];
    if (!all.some(slotPlaying)) {
      all.forEach((s) => ((s.recent = []), (s.subBlocks = [])));
      clearInterval(slotTimer);
      slotTimer = undefined;
      return;
    }
    if (g.ctx.state !== "running") return;
    tick++;
    const n = Math.min(buf.length, Math.round(g.ctx.sampleRate * 0.1));
    for (const slot of all) {
      const el = slotPlaying(slot);
      if (!el) {
        slot.recent = [];
        slot.subBlocks = [];
        continue;
      }
      let sum = 0;
      for (const m of slot.meters) {
        m.getFloatTimeDomainData(buf);
        let acc = 0;
        for (let i = buf.length - n; i < buf.length; i++) acc += buf[i] * buf[i];
        sum += acc / n;
      }
      slot.recent.push(sum);
      if (slot.recent.length > 4) slot.recent.shift();
      // Only the song being heard counts: a silent player is preloading or parked.
      if (!slot.song || el.seeking || levelAt(slot.ramp, now()) < 0.01) {
        slot.subBlocks = [];
        continue;
      }
      slot.subBlocks.push(sum);
      if (slot.subBlocks.length > 4) slot.subBlocks.shift();
      if (slot.subBlocks.length === 4) slot.blocks.push(slot.subBlocks.reduce((a, b) => a + b, 0) / 4);
      if (slot.blocks.length > 3000) slot.blocks.splice(0, slot.blocks.length - 3000);
      if (tick % 10 !== 0) continue;
      const measured = integratedLoudness(slot.blocks, 25);
      if (measured === null) continue;
      slot.loudness = blendLoudness(slot.prior, measured, slot.blocks.length);
      applySlotNorm(slot, slot.prior !== undefined ? 3 : 1.5);
    }
    if (Date.now() - saved > 15_000) {
      saved = Date.now();
      all.forEach(rememberSlot);
    }
  }, 100);
}

/**
 * On while the two-player engine drives playback: the single-player engine's
 * fades, silence trimming and second player stay out of it. Call it before
 * handing playback to the other side (e.g. before loading a local file).
 */
export function setEngineDriven(on: boolean): void {
  if (on === engineDriven) return;
  if (on) {
    if (xf.phase === "mixing") endOverlap();
    else if (xf.phase !== "idle") abortOverlap();
    rememberLoudness();
  } else if (slots) {
    rememberSlot(slots.a);
    rememberSlot(slots.b);
  }
  engineDriven = on;
  songId = null;
  blocks = [];
  subBlocks = [];
  fadingOut = false;
  fadeInPending = false;
  fadeInUntil = 0;
  quietMs = 0;
  advancedFor = null;
  if (graph) {
    const t = now();
    graph.fade.gain.cancelScheduledValues(0);
    graph.fade.gain.setValueAtTime(1, t);
  }
  if (!on) audioStore.set({ loudness: null });
  applyNorm(0.3);
  applyVolume();
}

/** Keeps Settings' "Right now" line true for the two-player engine. `why`: why the songs didn't overlap. */
export function noteEngineMix(mode: "overlap" | "none", seconds = 0, why = ""): void {
  if (mode === "overlap") fadeStatusStore.set({ lastFadeAt: Date.now(), lastFadeSeconds: Math.round(seconds * 10) / 10, lastNoFade: "", lastMode: "overlap", overlapIssue: "" });
  else fadeStatusStore.set({ lastNoFade: why, overlapIssue: why });
}

// ---------------------------------------------------------------------------
// Safety: if the engine only hears silence, turn it off
// ---------------------------------------------------------------------------

// Once the engine has heard real audio on this computer, it works here: from
// then on, silence is just quiet music (intros, skits, gaps), never a reason
// to switch the engine off. Before that, only a long stretch of pure digital
// silence across two different songs counts.
const VERIFIED = "audio.verified";
function watchForSilence(el: HTMLMediaElement, song: () => string | null = () => songId): void {
  if (loadSetting<boolean>(VERIFIED, false)) return;
  const buf = new Float32Array(2048);
  let silentMs = 0;
  let lastTime = el.currentTime;
  let silentSongs = new Set<string>();
  const timer = setInterval(() => {
    const g = graph;
    if (!g || audioStore.get().reason) return clearInterval(timer);
    const advancing = !el.paused && el.currentTime > lastTime + 0.2;
    lastTime = el.currentTime;
    if (!advancing || el.muted || g.ctx.state !== "running") return;
    let peak = 0;
    for (const m of [...g.meters, ...(slots?.a.meters ?? []), ...(slots?.b.meters ?? [])]) {
      m.getFloatTimeDomainData(buf);
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
    }
    if (peak > 0) {
      saveSetting(VERIFIED, true); // heard sound: the engine works on this PC
      return clearInterval(timer);
    }
    silentMs += 500;
    if (silentMs >= 12_000) {
      silentSongs.add(song() ?? el.currentSrc ?? "?");
      silentMs = 0;
    }
    if (silentSongs.size >= 2) {
      clearInterval(timer);
      silentSongs = new Set();
      const reason = "Web Audio can't hear Apple Music's protected stream on this computer.";
      console.error("[orchard] audio engine heard only silence in two songs; turning it off");
      saveSetting("audio.blocked", reason);
      setAudio({ engine: false });
      audioStore.set({ reason, status: "unavailable" });
      setTimeout(() => location.reload(), 1200);
    }
  }, 500);
}

/** Let the engine try again (after it turned itself off). */
export function retryEngine(): void {
  saveSetting("audio.blocked", null);
  setAudio({ engine: true });
  location.reload();
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

let started = false;
export function initAudio(): void {
  if (started) return;
  started = true;
  // Handy in DevTools: __orchardAudio.get()
  (globalThis as unknown as { __orchardAudio?: unknown }).__orchardAudio = audioStore;
  // Handy in DevTools: __orchardPeak() -> loudest sample the engine hears right now (0 = silence)
  (globalThis as unknown as { __orchardPeak?: () => number }).__orchardPeak = enginePeak;
  // Handy in DevTools: __orchardFade() -> the song-fade gain right now (1 = full, ~0 = faded out), and whether fades apply here.
  (globalThis as unknown as { __orchardFade?: () => unknown }).__orchardFade = () => ({
    gain: graph?.fade.gain.value ?? null,
    fadesHere: fadesHere(),
    context: playContext,
    fadingOut,
    fadeInPending,
    overlap: {
      phase: xf.phase,
      song: xf.song,
      deck: xf.deck?.kind ?? null,
      tail: graph?.tailFade.gain.value ?? null,
      noOverlapFor: xf.noOverlapFor,
      offsetMs: xf.lastOffset === null ? null : Math.round(xf.lastOffset * 10000) / 10,
    },
  });
  watchStreamFormat();
  loadLoudness();
  // Last measurements before closing (the 15 s save may not have run yet).
  window.addEventListener("pagehide", () => {
    rememberLoudness();
    if (slots) [slots.a, slots.b].forEach(rememberSlot);
    saveLoudness();
  });
  const s = audioStore.get();
  if (!s.settings.engine || s.reason) audioStore.set({ status: s.reason ? "unavailable" : "off" });
  mediaElementListeners.add(connect);
  onDeckElement(connectDeck);
  knownMediaElements().forEach(connect);
  outputStore.subscribe(() => void routeOutput());
  applyQuality();
  applyVolume();
}
