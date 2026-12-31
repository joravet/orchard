/**
 * Preload: exposes a tiny, explicit bridge to the page as `window.orchardNative`.
 * The injected UI uses it for app status and a few window/system actions.
 * No Node APIs reach the page.
 */
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import { METRICS_STUB } from "./metricsStub";
import { MUSIC_ORIGIN } from "./pageOrigin";
import type { UpdateState } from "./updateRules";

// Before Apple's scripts run (main world).
if (/(^|\.)music\.apple\.com$/.test(location.hostname)) void webFrame.executeJavaScript(METRICS_STUB).catch(() => {});

type Status = {
  widevine: { ok: boolean; detail: string };
  platform: string;
  version: string;
  electron: string;
  chrome: string;
};

const bridge = {
  status: (): Status => ipcRenderer.sendSync("orchard:status") as Status,
  openExternal: (url: string) => ipcRenderer.send("orchard:open-external", url),
  toggleDevTools: () => ipcRenderer.send("orchard:toggle-devtools"),
  setTitleBarColor: (color: string, symbolColor: string) =>
    ipcRenderer.send("orchard:title-bar-color", color, symbolColor),
  setMiniPlayer: (on: boolean) => ipcRenderer.send("orchard:mini-player", !!on),
  setFullScreen: (on: boolean) => ipcRenderer.send("orchard:fullscreen", !!on),
  lrclib: (endpoint: "get" | "search", params: Record<string, string | number>) =>
    ipcRenderer.invoke("orchard:lrclib", endpoint, params) as Promise<{ status: number; body: string }>,

  // --- desktop: tray, startup, Discord ---
  prefs: {
    get: () => ipcRenderer.invoke("orchard:prefs:get"),
    set: (patch: Record<string, boolean>) => ipcRenderer.invoke("orchard:prefs:set", patch),
  },
  nowPlaying: (np: { title: string; artist: string; playing: boolean }) => ipcRenderer.send("orchard:now-playing", np),
  discord: (clientId: string | null, activity: Record<string, unknown> | null) => ipcRenderer.send("orchard:discord", clientId, activity),
  onCommand: (cb: (cmd: string) => void) => {
    const h = (_e: unknown, cmd: string) => cb(cmd);
    ipcRenderer.on("orchard:command", h);
    return () => ipcRenderer.removeListener("orchard:command", h);
  },

  // --- Last.fm (signed in the main process; the secret never reaches the page) ---
  lastfm: {
    status: () => ipcRenderer.invoke("orchard:lastfm:status"),
    configure: (apiKey: string, secret: string) => ipcRenderer.invoke("orchard:lastfm:configure", apiKey, secret),
    begin: () => ipcRenderer.invoke("orchard:lastfm:begin"),
    finish: () => ipcRenderer.invoke("orchard:lastfm:finish"),
    disconnect: () => ipcRenderer.invoke("orchard:lastfm:disconnect"),
    call: (method: string, params: Record<string, string>, opts: { signed?: boolean; post?: boolean } = {}) =>
      ipcRenderer.invoke("orchard:lastfm:call", method, params, opts),
  },
  /** Clear the sign-in cookies and Apple's caches (Settings → About → Reset everything). */
  resetSession: () => ipcRenderer.invoke("orchard:reset-session") as Promise<boolean>,
  /** Memory in use, in MB (Settings → About). */
  memory: () => ipcRenderer.invoke("orchard:memory") as Promise<{ total: number; app: number; page: number; graphics: number } | null>,
  /** Daily safety copies of the Listen List and settings. */
  backup: {
    save: (json: string) => ipcRenderer.invoke("orchard:backup:save", json) as Promise<boolean>,
    read: (index: number) => ipcRenderer.invoke("orchard:backup:read", index) as Promise<string | null>,
  },
  /** Fetch a text file from an allow-listed host (AutoEQ headphone profiles). */
  fetchText: (url: string) => ipcRenderer.invoke("orchard:fetch-text", url),

  // --- in-app updates (installed app only). No arguments: the page can't choose what or from where. ---
  update: {
    get: () => ipcRenderer.invoke("orchard:update:get"),
    check: () => ipcRenderer.invoke("orchard:update:check"),
    download: () => ipcRenderer.invoke("orchard:update:download"),
    install: () => ipcRenderer.invoke("orchard:update:install"),
    onState: (cb: (state: UpdateState) => void) => {
      const h = (_e: unknown, state: UpdateState) => cb(state);
      ipcRenderer.on("orchard:update:state", h);
      return () => ipcRenderer.removeListener("orchard:update:state", h);
    },
  },

  // --- local files ---
  local: {
    folders: () => ipcRenderer.invoke("orchard:local:folders"),
    addFolder: () => ipcRenderer.invoke("orchard:local:add-folder"),
    removeFolder: (folder: string) => ipcRenderer.invoke("orchard:local:remove-folder", folder),
    addPaths: (paths: string[]) => ipcRenderer.invoke("orchard:local:add-paths", paths),
    scan: (known: Record<string, { mtime: number; size: number }>) => ipcRenderer.invoke("orchard:local:scan", known),
    onProgress: (cb: (done: number, total: number) => void) => {
      const h = (_e: unknown, done: number, total: number) => cb(done, total);
      ipcRenderer.on("orchard:local:progress", h);
      return () => ipcRenderer.removeListener("orchard:local:progress", h);
    },
    lrc: (file: string) => ipcRenderer.invoke("orchard:local:lrc", file),
    show: (file: string) => ipcRenderer.send("orchard:local:show", file),
    importFolder: (preferred?: string) => ipcRenderer.invoke("orchard:local:import-folder", preferred),
    pickImportFolder: () => ipcRenderer.invoke("orchard:local:pick-import-folder"),
    pickFiles: () => ipcRenderer.invoke("orchard:local:pick-files"),
    import: (paths: string[], folder: string) => ipcRenderer.invoke("orchard:local:import", paths, folder),
    countAudio: (paths: string[]) => ipcRenderer.invoke("orchard:local:count-audio", paths),
    /** Full path of a dropped File (Electron's replacement for File.path). */
    pathForFile: (file: File) => {
      const path = webUtils.getPathForFile(file);
      // Only real files you dropped have a path; the main process accepts no others.
      if (path) ipcRenderer.send("orchard:local:dropped", path);
      return path;
    },
  },
};

if (location.origin === MUSIC_ORIGIN) contextBridge.exposeInMainWorld("orchardNative", bridge);
