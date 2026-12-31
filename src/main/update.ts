/**
 * In-app updates from the GitHub releases of this project (installed app only).
 * Where they come from is fixed when the app is built (resources/app-update.yml);
 * the page can only ask to check, download and install - it passes nothing in.
 * Nothing is downloaded without being asked for.
 */
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import * as updater from "electron-updater";
import fs from "node:fs";
import path from "node:path";
import { canCheck, isStaleInstaller, notesToText, updateErrorMessage, type UpdateState } from "./updateRules";

const FIRST_CHECK_MS = 20_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

export function setupUpdates(getWindow: () => BrowserWindow | null, log: (msg: string) => void): void {
  let state: UpdateState = { phase: app.isPackaged ? "idle" : "unsupported", current: app.getVersion() };
  const set = (patch: Partial<UpdateState>) => {
    state = { ...state, ...patch };
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send("orchard:update:state", state);
  };

  // Only Orchard's own window, on Apple Music, may ask.
  const trusted = (e: IpcMainInvokeEvent) => {
    const win = getWindow();
    if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame.parent) return false;
    try {
      return new URL(e.senderFrame.url).origin === "https://music.apple.com";
    } catch {
      return false;
    }
  };
  const handle = (name: string, run: () => void) =>
    ipcMain.handle(`orchard:update:${name}`, (e) => {
      if (!trusted(e)) throw new Error("Not allowed");
      run();
      return state;
    });

  if (!app.isPackaged) {
    for (const name of ["get", "check", "download", "install"]) handle(name, () => {});
    return;
  }

  const autoUpdater = updater.autoUpdater;
  autoUpdater.autoDownload = false;
  // Only ever applies to a download you asked for: if you quit before
  // restarting, it's installed as Orchard closes.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.disableWebInstaller = true;
  // electron-updater would send a random per-install id with its requests.
  autoUpdater.requestHeaders = { "x-user-staging-id": "none" };

  const fail = (doing: "check" | "download" | "install", err: unknown, phase: UpdateState["phase"]) => {
    log(`update ${doing} failed: ${String((err as Error)?.message ?? err).split("\n")[0].slice(0, 300)}`);
    set({ phase, percent: undefined, error: updateErrorMessage(err, doing) });
  };

  // An "error" event nobody listens to would throw. Checks and downloads also
  // reject (handled below); an installer that won't start only shows up here.
  autoUpdater.on("error", (err) => {
    if (state.phase === "installing") fail("install", err, "ready");
  });
  autoUpdater.on("download-progress", (p) => {
    const percent = Math.floor(p.percent);
    if (state.phase === "downloading" && percent !== state.percent) set({ percent });
  });

  const check = async () => {
    if (!canCheck(state.phase)) return;
    set({ phase: "checking", error: undefined });
    try {
      const result = await autoUpdater.checkForUpdates();
      if (result?.isUpdateAvailable) {
        set({ phase: "available", version: result.updateInfo.version, notes: notesToText(result.updateInfo.releaseNotes) });
      } else {
        set({ phase: "latest", version: undefined, notes: undefined });
      }
    } catch (err) {
      // A version found earlier can still be downloaded.
      fail("check", err, state.version ? "available" : "idle");
    }
  };

  const download = async () => {
    if (state.phase !== "available") return;
    set({ phase: "downloading", percent: 0, error: undefined });
    try {
      await autoUpdater.downloadUpdate();
      set({ phase: "ready", percent: undefined });
    } catch (err) {
      fail("download", err, "available");
    }
  };

  const install = async () => {
    const win = getWindow();
    if (state.phase !== "ready" || !win) return;
    set({ phase: "installing", error: undefined });
    try {
      // The installer closes whatever is still running after a second or so, so
      // have the page save the queue and position, and write them out, first.
      await win.webContents.executeJavaScript("window.dispatchEvent(new Event('pagehide')); void 0", true);
      await new Promise((r) => setTimeout(r, 700));
      win.webContents.session.flushStorageData();
    } catch (err) {
      log(`update: saving before install failed: ${String(err)}`);
    }
    log(`update: installing ${state.version}`);
    // Quits through app.quit(), so "close to tray" doesn't keep it open.
    autoUpdater.quitAndInstall(false, true);
  };

  handle("get", () => {});
  handle("check", () => void check());
  handle("download", () => void download());
  handle("install", () => void install());

  void removeOldInstaller();
  setTimeout(() => void check(), FIRST_CHECK_MS);
  setInterval(() => void check(), CHECK_EVERY_MS);
}

/** After an update, the ~100 MB installer it came from is still in the cache. */
async function removeOldInstaller(): Promise<void> {
  try {
    const config = await fs.promises.readFile(path.join(process.resourcesPath, "app-update.yml"), "utf8");
    const dir = /^updaterCacheDirName:\s*['"]?([\w .-]+?)['"]?\s*$/m.exec(config)?.[1];
    const local = process.env.LOCALAPPDATA;
    if (!dir || dir === "." || dir === ".." || !local) return;
    const pending = path.join(local, dir, "pending");
    const info = JSON.parse(await fs.promises.readFile(path.join(pending, "update-info.json"), "utf8")) as { fileName?: unknown };
    if (isStaleInstaller(String(info.fileName), app.getVersion())) await fs.promises.rm(pending, { recursive: true, force: true });
  } catch {
    /* nothing downloaded, or still in use: the next start tries again */
  }
}
