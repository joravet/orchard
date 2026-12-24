/**
 * Stand-in for engine/songPlayer.ts in the dev harness: a real <audio> element
 * through the real mixer, playing a tone whose pitch depends on the song, so
 * tests can tell which songs are sounding.
 *   __mockSongSeconds (30)   length of every song
 *   __mockLoadMs (300)       how long a load takes
 *   __mockOutro (0)          seconds each song takes to fade out by itself (to -40 dB)
 *   __mockFailSongs          song ids that refuse to load (Set or array)
 */
import type { MKMediaItem } from "../ui/musickit/types";
import { connectSlotElement } from "../ui/state/audio";
import { Superseded, type SlotId, type SongPlayer, type SongPlayerEvent } from "../ui/engine/types";

type Knobs = { __mockSongSeconds?: number; __mockLoadMs?: number; __mockOutro?: number; __mockFailSongs?: Iterable<string>; __mockPlayerLog?: string[] };
const knobs = window as unknown as Knobs;

/** 300-1100 Hz, by song id. */
export const mockPitch = (id: string) => 300 + ([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 41) * 20;

function tone(hz: number, seconds: number, outro: number): string {
  const rate = 8000;
  const n = Math.round(rate * seconds);
  const v = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const into = outro > 0 ? Math.max(0, 1 - (n - i) / rate / outro) : 0;
    v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 0.1 * 10 ** (-2 * into) * 32767), true);
  }
  return URL.createObjectURL(new Blob([v.buffer as ArrayBuffer], { type: "audio/wav" }));
}

export async function createMockSongPlayer(slot: SlotId): Promise<SongPlayer> {
  const log = (knobs.__mockPlayerLog ??= []);
  const el = new Audio();
  let gen = 0;
  let loaded = false;
  let want = false;
  let cb: (e: SongPlayerEvent) => void = () => {};
  connectSlotElement(slot, el);
  el.addEventListener("ended", () => {
    if (!loaded || !want) return;
    want = false;
    cb({ type: "ended" });
  });
  return {
    slot,
    async load(item: MKMediaItem, at = 0) {
      const my = ++gen;
      loaded = want = false;
      el.pause();
      log.push(`${slot} load ${item.id}`);
      await new Promise((r) => setTimeout(r, knobs.__mockLoadMs ?? 300));
      if (my !== gen) throw new Superseded();
      if ([...(knobs.__mockFailSongs ?? [])].includes(item.id)) throw new Error("CONTENT_UNAVAILABLE");
      if (el.src) URL.revokeObjectURL(el.src);
      el.src = tone(mockPitch(item.id), knobs.__mockSongSeconds ?? 30, knobs.__mockOutro ?? 0);
      await new Promise((r) => el.addEventListener("canplaythrough", r, { once: true }));
      if (my !== gen) throw new Superseded();
      el.currentTime = at;
      loaded = true;
    },
    async play() {
      if (!loaded) throw new Superseded();
      const my = gen;
      want = true;
      log.push(`${slot} play`);
      await el.play().catch(() => {});
      if (my !== gen) throw new Superseded();
    },
    async pause() {
      want = false;
      el.pause();
    },
    async seek(s) {
      el.currentTime = s;
    },
    stop() {
      gen++;
      loaded = want = false;
      el.pause();
      log.push(`${slot} stop`);
    },
    time: () => (loaded ? el.currentTime : 0),
    duration: () => (loaded ? el.duration || 0 : 0),
    playing: () => want,
    onEvent: (fn) => void (cb = fn),
  };
}
