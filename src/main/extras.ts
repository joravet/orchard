/**
 * Desktop niceties (main process): tray icon with playback controls,
 * close-to-tray, start with Windows, and Discord Rich Presence.
 */
import { app, Menu, nativeImage, Tray, type BrowserWindow } from "electron";
import { handle, listen } from "./ipc";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export type Prefs = { closeToTray: boolean; startWithWindows: boolean; startMinimized: boolean };
const DEFAULT_PREFS: Prefs = { closeToTray: false, startWithWindows: false, startMinimized: false };
const PREFS_FILE = () => path.join(app.getPath("userData"), "desktop-prefs.json");

export function loadPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(fs.readFileSync(PREFS_FILE(), "utf8")) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
function savePrefs(p: Prefs): void {
  try {
    fs.writeFileSync(PREFS_FILE(), JSON.stringify(p, null, 2));
  } catch {
    /* ignore */
  }
}

export const assetPath = (name: string) => path.join(app.getAppPath(), "assets", name);

/** Launched by "start with Windows" (or a shortcut with --hidden)? */
export const launchedHidden = () => process.argv.includes("--hidden");

let tray: Tray | null = null;
let quitting = false;
let nowPlaying = { title: "", artist: "", playing: false };

export function setupDesktop(getWindow: () => BrowserWindow | null): void {
  let prefs = loadPrefs();
  app.on("before-quit", () => (quitting = true));

  const send = (cmd: string) => getWindow()?.webContents.send("orchard:command", cmd);
  const show = () => {
    const w = getWindow();
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  };

  const buildTray = () => {
    if (!tray) {
      const icon = nativeImage.createFromPath(assetPath(process.platform === "win32" ? "icon.ico" : "tray.png"));
      tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
      tray.on("click", show);
    }
    const label = nowPlaying.title ? `${nowPlaying.title} — ${nowPlaying.artist}` : "Orchard";
    tray.setToolTip(label.length > 120 ? label.slice(0, 117) + "…" : label);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: nowPlaying.title ? label.slice(0, 60) : "Nothing playing", enabled: false },
        { type: "separator" },
        { label: nowPlaying.playing ? "Pause" : "Play", click: () => send("toggle") },
        { label: "Next", click: () => send("next") },
        { label: "Previous", click: () => send("previous") },
        { type: "separator" },
        { label: "Show Orchard", click: show },
        { label: "Quit", click: () => ((quitting = true), app.quit()) },
      ])
    );
  };
  buildTray();

  const applyLogin = () => {
    if (process.platform !== "win32" && process.platform !== "darwin") return;
    // In development Electron runs this folder as an app, so pass it along.
    const args = app.isPackaged ? [] : [app.getAppPath()];
    if (prefs.startMinimized) args.push("--hidden");
    app.setLoginItemSettings({ openAtLogin: prefs.startWithWindows, path: process.execPath, args });
  };
  applyLogin();

  handle("orchard:prefs:get", () => prefs);
  handle("orchard:prefs:set", (_e, patch: Partial<Prefs>) => {
    prefs = { ...prefs };
    for (const k of ["closeToTray", "startWithWindows", "startMinimized"] as const) if (typeof patch?.[k] === "boolean") prefs[k] = patch[k];
    savePrefs(prefs);
    applyLogin();
    return prefs;
  });
  listen("orchard:now-playing", (_e, np: Partial<typeof nowPlaying> | null) => {
    nowPlaying = { title: String(np?.title ?? ""), artist: String(np?.artist ?? ""), playing: !!np?.playing };
    buildTray();
  });

  listen("orchard:discord", (_e, clientId: string | null, activity: Record<string, unknown> | null) => {
    void discord.update(clientId, activity);
  });
}

/** Called from the window's "close" event: hide to the tray instead of quitting? */
export function shouldHideOnClose(): boolean {
  return !quitting && loadPrefs().closeToTray;
}

// ---------------------------------------------------------------------------
// Discord Rich Presence over Discord's local IPC pipe (no extra dependencies)
// ---------------------------------------------------------------------------

class DiscordRpc {
  private sock: net.Socket | null = null;
  private clientId: string | null = null;
  private ready = false;
  private pending: Record<string, unknown> | null = null;
  private connecting = false;
  private retryAt = 0;

  async update(clientId: string | null, activity: Record<string, unknown> | null): Promise<void> {
    if (!clientId) return this.close();
    if (clientId !== this.clientId) this.close();
    this.clientId = clientId;
    this.pending = activity;
    if (this.ready) return this.flush();
    if (!this.connecting && Date.now() >= this.retryAt) void this.connect();
  }

  private pipePath(i: number): string {
    if (process.platform === "win32") return `\\\\?\\pipe\\discord-ipc-${i}`;
    const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || "/tmp";
    return path.join(dir, `discord-ipc-${i}`);
  }

  private async connect(): Promise<void> {
    this.connecting = true;
    for (let i = 0; i < 10 && !this.sock; i++) {
      try {
        this.sock = await new Promise<net.Socket>((resolve, reject) => {
          const s = net.createConnection(this.pipePath(i), () => resolve(s));
          s.once("error", reject);
        });
      } catch {
        this.sock = null;
      }
    }
    this.connecting = false;
    if (!this.sock) {
      this.retryAt = Date.now() + 30_000; // Discord isn't running; try again later
      return;
    }
    let buf = Buffer.alloc(0);
    this.sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 8) {
        const len = buf.readInt32LE(4);
        if (len < 0 || len > 1_000_000) return void this.sock?.destroy(); // not Discord
        if (buf.length < 8 + len) break;
        let msg: { evt?: string } | null = null;
        try {
          msg = JSON.parse(buf.subarray(8, 8 + len).toString("utf8"));
        } catch {
          /* skip it */
        }
        buf = buf.subarray(8 + len);
        if (msg?.evt === "READY") {
          this.ready = true;
          this.flush();
        }
      }
    });
    const reset = () => {
      this.sock = null;
      this.ready = false;
      this.retryAt = Date.now() + 15_000;
    };
    this.sock.on("close", reset);
    this.sock.on("error", reset);
    this.write(0, { v: 1, client_id: this.clientId });
  }

  private write(op: number, payload: unknown): void {
    if (!this.sock) return;
    const json = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.alloc(8);
    header.writeInt32LE(op, 0);
    header.writeInt32LE(json.length, 4);
    this.sock.write(Buffer.concat([header, json]));
  }

  private flush(): void {
    this.write(1, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity: this.pending ?? undefined }, nonce: `${Date.now()}-${Math.random()}` });
  }

  close(): void {
    try {
      this.sock?.destroy();
    } catch {
      /* ignore */
    }
    this.sock = null;
    this.ready = false;
    this.clientId = null;
  }
}

const discord = new DiscordRpc();
