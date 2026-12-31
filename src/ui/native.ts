/** Typed access to the preload bridge, with safe fallbacks for the browser mock. */
import type { UpdateState } from "../main/updateRules";
type Status = {
  widevine: { ok: boolean; detail: string };
  platform: string;
  version: string;
  electron: string;
  chrome: string;
};

type NativeBridge = {
  status(): Status;
  openExternal(url: string): void;
  toggleDevTools(): void;
  setTitleBarColor(color: string, symbolColor: string): void;
  setMiniPlayer(on: boolean): void;
  setFullScreen(on: boolean): void;
  lrclib(endpoint: "get" | "search", params: Record<string, string | number>): Promise<{ status: number; body: string }>;
  local?: LocalBridge;
  prefs?: { get(): Promise<DesktopPrefs>; set(patch: Partial<DesktopPrefs>): Promise<DesktopPrefs> };
  nowPlaying?(np: { title: string; artist: string; playing: boolean }): void;
  discord?(clientId: string | null, activity: Record<string, unknown> | null): void;
  onCommand?(cb: (cmd: string) => void): () => void;
  lastfm?: LastfmBridge;
  fetchText?(url: string): Promise<string>;
  resetSession?(): Promise<boolean>;
  update?: UpdateBridge;
  /** MB; null while the window isn't on screen. */
  memory?(): Promise<{ total: number; app: number; page: number; graphics: number } | null>;
  backup?: { save(json: string): Promise<boolean>; read(index: number): Promise<string | null> };
};

export type LastfmStatus = { configured: boolean; connected: boolean; user: string | null; apiKey: string };
export type LastfmBridge = {
  status(): Promise<LastfmStatus>;
  configure(apiKey: string, secret: string): Promise<boolean>;
  begin(): Promise<boolean>;
  finish(): Promise<{ user: string }>;
  disconnect(): Promise<boolean>;
  call(method: string, params: Record<string, string>, opts?: { signed?: boolean; post?: boolean }): Promise<Record<string, unknown>>;
};

export type UpdateBridge = {
  get(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  download(): Promise<UpdateState>;
  install(): Promise<UpdateState>;
  onState(cb: (state: UpdateState) => void): () => void;
};

export type DesktopPrefs = { closeToTray: boolean; startWithWindows: boolean; startMinimized: boolean };

export type LocalTrackInfo = {
  path: string;
  mtime: number;
  size: number;
  title: string;
  artist: string;
  album: string;
  albumArtist?: string;
  track?: number;
  disc?: number;
  year?: number;
  genre?: string;
  duration: number;
  codec?: string;
  container?: string;
  lossless?: boolean;
  sampleRate?: number;
  bitsPerSample?: number;
  bitrate?: number;
  playable: boolean;
};

export type LocalBridge = {
  folders(): Promise<string[]>;
  addFolder(): Promise<string[]>;
  removeFolder(folder: string): Promise<string[]>;
  addPaths(paths: string[]): Promise<string[]>;
  scan(known: Record<string, { mtime: number; size: number }>): Promise<{ changed: LocalTrackInfo[]; unchanged: string[]; total: number }>;
  onProgress(cb: (done: number, total: number) => void): () => void;
  lrc(file: string): Promise<string | null>;
  show(file: string): void;
  importFolder(preferred?: string): Promise<string | null>;
  pickImportFolder(): Promise<string | null>;
  pickFiles(): Promise<string[]>;
  import(paths: string[], folder: string): Promise<{ copied: number; total: number; failed: string[] }>;
  countAudio(paths: string[]): Promise<number>;
  pathForFile(file: File): string;
};

/** URL the page can play / show for a local file (served by the main process). */
type DevHooks = { __orchardLocalFileUrl?: (p: string) => string };
export const localFileUrl = (p: string) =>
  (window as unknown as DevHooks).__orchardLocalFileUrl?.(p) ?? `orchard-local://file/${encodeURIComponent(p)}`;
/** `v` bumps when cover handling changes, so stale cached images aren't reused. */
export const localArtUrl = (p: string, size = 300) => `orchard-local://art/${encodeURIComponent(p)}?s=${size}&v=2`;

const fallback: NativeBridge = {
  status: () => ({
    widevine: { ok: true, detail: "browser" },
    platform: "browser",
    version: "dev",
    electron: "-",
    chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? "-",
  }),
  openExternal: (url) => window.open(url, "_blank"),
  toggleDevTools: () => {},
  setTitleBarColor: () => {},
  setMiniPlayer: () => {},
  lrclib: async (endpoint, params) => {
    // Browser/dev mode: try directly (the mock serves its own lyrics anyway).
    const url = new URL(`https://lrclib.net/api/${endpoint}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    try {
      const res = await fetch(url);
      return { status: res.status, body: await res.text() };
    } catch {
      return { status: 0, body: "" };
    }
  },
  setFullScreen: (on) => {
    if (on) void document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  },
};

const bridge = (window as unknown as { orchardNative?: Partial<NativeBridge> }).orchardNative;
/** Real bridge in Electron (older preloads may lack newer methods), fallback in the browser mock. */
export const native: NativeBridge = bridge ? ({ ...fallback, ...bridge } as NativeBridge) : fallback;

export const isWindows = native.status().platform === "win32";
export const isMac = native.status().platform === "darwin";
