// Dev harness: install the mock MusicKit, then boot the real UI.
import { createMockMusicKit } from "./mock-musickit";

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
  const rate = 22050, n = rate * 2;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 330 * i) / rate) * 0.1 * 32767), true);
  let bin = ""; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  toneUrl = `data:audio/wav;base64,${btoa(bin)}`;
  return toneUrl;
};

(window as unknown as { orchardNative: unknown }).orchardNative = {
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

await import("../ui/index");
