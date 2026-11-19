/**
 * Orchard's audio engine.
 *
 * MusicKit plays through an ordinary <audio>/<video> element. We route that
 * element through the Web Audio API:
 *
 *   element ─► input ─┬─► normalize ─► fade ─► preamp ─► EQ ×10 ─► stereo width ─► limiter ─► volume ─► speakers
 *                     └─► K-weighting ─► L/R meters (loudness, for normalization)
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
  normalizationGain,
  volumeCurve,
} from "../lib/loudness";
import { knownMediaElements, mediaElementListeners, outputStore } from "./output";
import { cacheGet, cacheSet } from "../lib/cache";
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

/** Watch which audio format MusicKit feeds into Media Source Extensions. */
function watchStreamFormat(): void {
  try {
    const proto = MediaSource.prototype as MediaSource & { __orchardWatched?: boolean };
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

  const g: Graph = { ctx, input, norm, fade, preamp, corr, corrGain, eq, mid, side, limiter, volume, meters, feed };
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
  if (!s.settings.engine || s.reason || connected.has(el) || el.dataset.orchardDirect === "1") return;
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
  for (const m of graph.meters) {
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
  if ("speed" in patch || "keepPitch" in patch || "speedControl" in patch) knownMediaElements().forEach(applyElementSettings);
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

export function applyQuality(): void {
  try {
    const m = mk() as unknown as { bitrate?: number };
    const kit = (globalThis as unknown as { MusicKit?: { PlaybackBitrate?: { HIGH: number; STANDARD: number } } }).MusicKit;
    const high = kit?.PlaybackBitrate?.HIGH ?? 256;
    const std = kit?.PlaybackBitrate?.STANDARD ?? 64;
    m.bitrate = audioStore.get().settings.quality === "high" ? high : std;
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
  const s = audioStore.get();
  const db = s.settings.normalize ? (s.loudness !== null ? normalizationGain(s.settings.target, s.loudness) : carryDb) : 0;
  if (s.loudness !== null) carryDb = db;
  audioStore.set({ gainDb: Math.round(db * 10) / 10 });
  graph.norm.gain.setTargetAtTime(dbToGain(db), now(), Math.max(0.01, tau));
}

let meterTimer: ReturnType<typeof setInterval> | undefined;
function startMeter(): void {
  clearInterval(meterTimer);
  const buf = new Float32Array(8192);
  let tick = 0;
  meterTimer = setInterval(() => {
    const g = graph;
    if (!g) return;
    let playing = false;
    playing = transport.isPlaying();
    if (!playing || g.ctx.state !== "running") return;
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
        const weight = Math.min(1, blocks.length / 300);
        const value = remembered !== undefined ? remembered * (1 - weight) + measured * weight : measured;
        audioStore.set({ loudness: Math.round(value * 10) / 10 });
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

function fadeIn(): void {
  if (!graph) return;
  const s = audioStore.get().settings;
  const dur = fadesHere() ? Math.min(3, s.fade / 2) : s.smoothSkip ? 0.25 : 0;
  const t = now();
  graph.fade.gain.cancelScheduledValues(t);
  fadingOut = false;
  quietMs = 0;
  if (!dur) {
    graph.fade.gain.setValueAtTime(1, t);
    return;
  }
  graph.fade.gain.setValueCurveAtTime(fadeCurve(s.fadeCurve, 0.0001, 1), t, dur);
}

/** Where "what's playing" comes from: MusicKit, or Orchard's local-file player. */
export type Transport = {
  time(): { time: number; duration: number } | null;
  isPlaying(): boolean;
  hasNext(): boolean;
  skip(): void;
};

const appleTransport: Transport = {
  time() {
    try {
      const m = mk();
      const duration = m.currentPlaybackDuration;
      const el = knownMediaElements().find((e) => !e.paused && !localElements.has(e));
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
};
let transport: Transport = appleTransport;
/** Apple playback position, precise when the media element can be read (MusicKit reports whole seconds). */
export const applePlaybackTime = () => appleTransport.time();
/** The player hooks in here so early advances (crossfade, trimmed silence) keep the play button steady. */
export const transitionHooks = { beforeSkip: () => {} };
/** Elements owned by the local-file player (their volume is ours to set). */
const localElements = new Set<HTMLMediaElement>();
export function setTransport(t: Transport | null, el?: HTMLMediaElement): void {
  transport = t ?? appleTransport;
  if (el) localElements.add(el);
  applyVolume();
}

// What's playing: an album, a playlist... (set by the player), for "fade only on albums".
let playContext = "other";
export function setPlayContext(kind: string): void {
  playContext = kind;
}
/** Are song-to-song fades on for what's playing now? */
function fadesHere(): boolean {
  const s = audioStore.get().settings;
  return s.fade > 0 && s.fadeContexts.includes(playContext);
}

/** Kept for the MusicKit time event; the real work happens in transitionTick (10×/s). */
export function onTime(_time: number, _duration: number): void {}

let advancedFor: string | null = null;
let quietMs = 0;

const preciseTime = () => transport.time();
const hasNext = () => transport.hasNext();

function advance(reason: string): void {
  if (!songId || advancedFor === songId || !hasNext()) return;
  advancedFor = songId;
  console.info(`[orchard] transition: next song early (${reason})`);
  if (transport !== appleTransport) transitionHooks.beforeSkip();
  transport.skip();
}

/** End-of-song handling: fade out (only where enabled) and skip trailing silence. */
function transitionTick(level: number): void {
  const g = graph;
  const pt = preciseTime();
  if (!g || !pt) return;
  const s = audioStore.get().settings;
  const left = pt.duration - pt.time;
  const fading = fadesHere() && pt.duration >= s.fade * 3;
  const t = now();

  if (fading && left <= s.fade && left > 0.15 && !fadingOut) {
    fadingOut = true;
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

  // Trailing silence: near the end, ~1.5 s below -55 LUFS -> move on.
  if (s.trimSilence && left < 25 && left > 1.5 && pt.time > 30) {
    quietMs = level < -55 ? quietMs + 100 : 0;
    if (quietMs >= 1500) advance("silent ending");
  } else quietMs = 0;
}

/** Fade out quickly (for pause/skip); resolves when silent. */
export function fadeOutQuick(ms = 180): Promise<void> {
  if (!engineActive() || !graph || !audioStore.get().settings.smoothSkip) return Promise.resolve();
  const t = now();
  graph.fade.gain.cancelScheduledValues(t);
  graph.fade.gain.setValueAtTime(Math.max(0.0001, graph.fade.gain.value), t);
  graph.fade.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  return new Promise((r) => setTimeout(r, ms));
}

/** Playback (re)started by anything: make sure we're not still faded out from a pause. */
export function ensureAudible(): void {
  if (!graph || fadingOut) return;
  if (graph.fade.gain.value < 0.5) fadeBack();
}

/** Bring the sound back after a quick fade (resume). */
export function fadeBack(ms = 220): void {
  if (!graph || graph.fade.gain.value >= 0.5) return;
  const t = now();
  graph.fade.gain.cancelScheduledValues(t);
  graph.fade.gain.setValueAtTime(0.0001, t);
  graph.fade.gain.exponentialRampToValueAtTime(1, t + ms / 1000);
}

// ---------------------------------------------------------------------------
// Safety: if the engine only hears silence, turn it off
// ---------------------------------------------------------------------------

// Once the engine has heard real audio on this computer, it works here: from
// then on, silence is just quiet music (intros, skits, gaps), never a reason
// to switch the engine off. Before that, only a long stretch of pure digital
// silence across two different songs counts.
const VERIFIED = "audio.verified";
function watchForSilence(el: HTMLMediaElement): void {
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
    for (const m of g.meters) {
      m.getFloatTimeDomainData(buf);
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
    }
    if (peak > 0) {
      saveSetting(VERIFIED, true); // heard sound: the engine works on this PC
      return clearInterval(timer);
    }
    silentMs += 500;
    if (silentMs >= 12_000) {
      silentSongs.add(songId ?? el.currentSrc ?? "?");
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
  watchStreamFormat();
  loadLoudness();
  // Last measurements before closing (the 15 s save may not have run yet).
  window.addEventListener("pagehide", () => {
    rememberLoudness();
    saveLoudness();
  });
  const s = audioStore.get();
  if (!s.settings.engine || s.reason) audioStore.set({ status: s.reason ? "unavailable" : "off" });
  mediaElementListeners.add(connect);
  knownMediaElements().forEach(connect);
  outputStore.subscribe(() => void routeOutput());
  applyQuality();
  applyVolume();
}
