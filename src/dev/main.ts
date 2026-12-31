// Dev harness: install the mock MusicKit, then boot the real UI.
import { createMockMusicKit } from "./mock-musickit";
import { updateErrorMessage, type UpdateState } from "../main/updateRules";

const instance = createMockMusicKit();
(window as unknown as { MusicKit: unknown }).MusicKit = { getInstance: () => instance };

// Mock LRCLIB (lyrics fallback) so it works offline.
// Mock local files: a few fake FLAC/MP3 tracks that play a generated tone.
const mockLocalTracks = Array.from({ length: 12 }, (_, i) => ({
  path: `C:\\Users\\me\\Music\\Rips\\Album ${1 + (i >> 2)}\\${String((i % 4) + 1).padStart(2, "0")} Local Song ${i + 1}.${i % 3 ? "flac" : "mp3"}`,
  mtime: 1,
  size: 1,
  title: `Local Song ${i + 1}`,
  artist: i < 6 ? "Basement Tapes" : "Kitchen Radio",
  album: `Album ${1 + (i >> 2)}`,
  track: (i % 4) + 1,
  duration: 75 + i * 7,
  codec: i % 3 ? "FLAC" : "MPEG 1 Layer 3",
  lossless: i % 3 !== 0,
  sampleRate: i % 2 ? 96000 : 44100,
  bitsPerSample: i % 2 ? 24 : 16,
  bitrate: i % 3 ? undefined : 320000,
  playable: true,
}));
let mockFolders = ["C:\\Users\\me\\Music\\Rips"];
let toneUrl: string | null = null;
(window as unknown as { __orchardLocalFileUrl: (p: string) => string }).__orchardLocalFileUrl = () => {
  if (toneUrl) return toneUrl;
  // 40 s (long enough for crossfade tests: real currentTime, real seeking).
  const rate = 8000, n = rate * 40;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  // A tone plus soft noise: like music, it never exactly repeats (crossfade alignment measures it).
  let seed = 12345;
  const noise = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 4294967296) * 2 - 1;
  };
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round((Math.sin((2 * Math.PI * 330 * i) / rate) * 0.08 + noise() * 0.03) * 32767), true);
  let bin = ""; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  toneUrl = `data:audio/wav;base64,${btoa(bin)}`;
  return toneUrl;
};

// The second player for true crossfades (the real one is a second MusicKit in
// a hidden frame). A 660 Hz tone that reports the main player's position, so
// it lines up at once; the orchestration (switch, fades, stop) is real.
(window as unknown as { __orchardMockDeck: unknown }).__orchardMockDeck = (attach: (el: HTMLMediaElement) => void) => {
  const rate = 8000, n = rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 660 * i) / rate) * 0.1 * 32767), true);
  let bin = ""; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const el = new Audio(`data:audio/wav;base64,${btoa(bin)}`);
  el.loop = true;
  el.dataset.orchardDeck = "1";
  let on = false;
  const w = window as unknown as { __mockDeckLog?: string[] };
  w.__mockDeckLog = [];
  return {
    kind: "apple",
    async start(src: { id?: string }) {
      w.__mockDeckLog!.push(`start ${src.id}`);
      attach(el);
      await el.play();
      on = true;
    },
    async seek() {},
    time: () => (on ? instance.currentPlaybackTime : null),
    duration: () => instance.currentPlaybackDuration,
    playing: () => on,
    setRate() {},
    stop() {
      if (on) w.__mockDeckLog!.push("stop");
      el.pause();
      on = false;
    },
  };
};

// In-app updates. window.__mockUpdate("available" | "downloading" | "ready" | "latest" |
// "offline" | "none" | "limited" | "badfile" | "dev") fakes a state; "Check for
// updates" finds what __mockUpdate last set up (default: a newer version).
const mockNotes = "• Faster search\n• Fixes for lyrics\n\nThanks for using Orchard.";
let updateState: UpdateState = { phase: "idle", current: "0.1.0" };
let updateListener: (s: UpdateState) => void = () => {};
let updateTimer: ReturnType<typeof setInterval> | undefined;
let updateOnCheck = "available";
const setUpdate = (patch: Partial<UpdateState>) => {
  updateState = { ...updateState, error: undefined, percent: undefined, ...patch };
  updateListener(updateState);
  return updateState;
};
const fakeUpdate = (name: string) => {
  clearInterval(updateTimer);
  updateOnCheck = name;
  const found = { version: "0.2.0", notes: mockNotes };
  const none = { version: undefined, notes: undefined };
  if (name === "available") return setUpdate({ phase: "available", ...found });
  if (name === "ready") return setUpdate({ phase: "ready", ...found });
  if (name === "latest") return setUpdate({ phase: "latest", ...none });
  if (name === "dev") return setUpdate({ phase: "unsupported", ...none });
  if (name === "offline") return setUpdate({ phase: "idle", ...none, error: updateErrorMessage(new Error("net::ERR_INTERNET_DISCONNECTED"), "check") });
  if (name === "none") return setUpdate({ phase: "idle", ...none, error: updateErrorMessage({ statusCode: 404 }, "check") });
  if (name === "limited") return setUpdate({ phase: "idle", ...none, error: updateErrorMessage({ statusCode: 429 }, "check") });
  if (name === "badfile") return setUpdate({ phase: "available", ...found, error: updateErrorMessage({ code: "ERR_CHECKSUM_MISMATCH" }, "download") });
  let percent = 0;
  setUpdate({ phase: "downloading", percent, ...found });
  updateTimer = setInterval(() => {
    percent += 5;
    if (percent < 100) setUpdate({ phase: "downloading", percent });
    else fakeUpdate("ready");
  }, 250);
  return updateState;
};
(window as unknown as { __mockUpdate: unknown }).__mockUpdate = fakeUpdate;
const mockUpdates = {
  get: async () => updateState,
  check: async () => {
    setUpdate({ phase: "checking" });
    setTimeout(() => fakeUpdate(updateOnCheck), 600);
    return updateState;
  },
  download: async () => fakeUpdate("downloading"),
  install: async () => setUpdate({ phase: "installing" }),
  onState: (cb: (s: UpdateState) => void) => {
    updateListener = cb;
    return () => {};
  },
};

(window as unknown as { orchardNative: unknown }).orchardNative = {
  update: mockUpdates,
  local: {
    folders: async () => mockFolders,
    addFolder: async () => mockFolders,
    removeFolder: async (f: string) => (mockFolders = mockFolders.filter((x) => x !== f)),
    addPaths: async () => mockFolders,
    scan: async () => ({ changed: mockFolders.length ? mockLocalTracks : [], unchanged: [], total: mockLocalTracks.length }),
    onProgress: () => () => {},
    lrc: async () => null,
    show: () => {},
    importFolder: async () => "C:\\Users\\me\\Music\\Apple Music\\Media\\Automatically Add to Apple Music",
    pickImportFolder: async () => null,
    pickFiles: async () => [],
    import: async (paths: string[]) => ({ copied: paths.length, total: paths.length, failed: [] }),
    countAudio: async (paths: string[]) => paths.length,
    pathForFile: () => "",
  },
  memory: async () => ({ total: 520, app: 170, page: 210, graphics: 140 }),
  // Backups: kept under localStorage "mock.backup" (one file).
  backup: {
    save: async (json: string) => (localStorage.setItem("mock.backup", json), true),
    read: async (i: number) => (i === 0 ? localStorage.getItem("mock.backup") : null),
  },
  lrclib: async (_endpoint: string, params: Record<string, string | number>) => {
    const lines = Array.from({ length: 30 }, (_, i) => {
      const t = 3 + i * 6;
      const mm = String(Math.floor(t / 60)).padStart(2, "0");
      const ss = String(t % 60).padStart(2, "0");
      return `[${mm}:${ss}.00]${params.track_name} line ${i + 1} from the open lyrics database`;
    });
    return { status: 200, body: JSON.stringify({ trackName: params.track_name, duration: params.duration, syncedLyrics: lines.join("\n") }) };
  },
};

// Simulate music.apple.com's own keyboard shortcuts, which swallow Space
// (play/pause) - Orchard's text boxes must still be able to type spaces.
document.addEventListener("keydown", (e) => {
  if (e.key === " ") {
    e.preventDefault();
    console.log("[mock] apple page saw Space");
  }
});

// What really comes out of the audio engine: window.__mockOut is an analyser on
// its output. localStorage "mock.mute" = "1" keeps the speakers silent.
{
  const connect = AudioNode.prototype.connect as (...a: unknown[]) => unknown;
  AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode, ...rest: unknown[]) {
    if (!(to instanceof AudioDestinationNode)) return connect.call(this, to, ...rest);
    const tap = this.context.createAnalyser();
    tap.fftSize = 8192;
    tap.smoothingTimeConstant = 0;
    connect.call(this, tap);
    (window as unknown as { __mockOut?: AnalyserNode }).__mockOut = tap;
    const speaker = this.context.createGain();
    speaker.gain.value = localStorage.getItem("mock.mute") === "1" ? 0 : 1;
    connect.call(tap, speaker);
    return connect.call(speaker, to);
  } as AudioNode["connect"];
}

// The two-player engine's stand-in players (localStorage "orchard.engine.twoPlayers" = "false": the old player).
const { createMockSongPlayer } = await import("./mock-song-player");
(window as unknown as { __orchardMockSongPlayer: unknown }).__orchardMockSongPlayer = createMockSongPlayer;

await import("../ui/index");
