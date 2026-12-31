/**
 * Orchard main process.
 *
 * How it works:
 *   1. castLabs Electron (ECS) installs Google's Widevine CDM so DRM-protected
 *      Apple Music streams play in full (stock Electron only gets previews).
 *   2. We load music.apple.com itself. Apple's page configures MusicKit with its
 *      own developer token, so we never handle or copy tokens ourselves.
 *   3. Once the page is up we inject our React UI bundle (dist/ui/orchard-ui.js),
 *      which hides Apple's interface and drives the page's MusicKit instance.
 */
import { app, BrowserWindow, components, crashReporter, Menu, net, screen, session, shell, type Session } from "electron";
import fs from "node:fs";
import path from "node:path";
import { setupBackups } from "./backup";
import { registerLocalScheme, setupLocalFiles } from "./local";
import { assetPath, launchedHidden, setupDesktop, shouldHideOnClose } from "./extras";
import { setupLastfm } from "./lastfm";
import { answerOnly, handle, listen } from "./ipc";
import { memoryUse } from "./memory";
import { METRICS_STUB } from "./metricsStub";
import { isAppleHost, isMusicPage, isSignInHost, mayCheck, mayRequest, MUSIC_ORIGIN, pageCsp } from "./pageRules";
import { setupUpdates } from "./update";

/**
 * The page under Orchard's UI. Its search page rather than its home page: the
 * same app and MusicKit, without the dozen moving covers and rows of artwork
 * that cost hundreds of MB, unseen. (index.tsx goes to the home page if this
 * one ever stops working.)
 */
const APPLE_MUSIC_URL = "https://music.apple.com/search";
const PARTITION = "persist:orchard";
const BG_COLOR = "#0c0c0f";

let mainWindow: BrowserWindow | null = null;
let widevineStatus: { ok: boolean; detail: string } = { ok: false, detail: "not checked" };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Apple Music blocks/degrades unknown browsers, so present a plain Chrome UA
 * that matches the bundled Chromium major version (no "Electron/x" token).
 */
function chromeUserAgent(): string {
  const major = (process.versions.chrome ?? "140").split(".")[0];
  const platform =
    process.platform === "win32"
      ? "Windows NT 10.0; Win64; x64"
      : process.platform === "darwin"
        ? "Macintosh; Intel Mac OS X 10_15_7"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function openExternalSafely(rawUrl: string): void {
  try {
    const { protocol } = new URL(rawUrl);
    if (protocol === "http:" || protocol === "https:") void shell.openExternal(rawUrl);
  } catch {
    /* ignore malformed urls */
  }
}

function uiBundlePath(): string {
  return path.join(__dirname, "..", "ui", "orchard-ui.js");
}

function wantsDevTools(): boolean {
  return process.argv.includes("--orchard-devtools") || process.env.ORCHARD_DEVTOOLS === "1";
}

// ---------------------------------------------------------------------------
// Session setup
// ---------------------------------------------------------------------------

const LOCAL_SCHEME_PREFIX = "orchard-local:";

function configureSession(ses: Session): void {
  ses.setUserAgent(chromeUserAgent());

  // Our UI is injected into music.apple.com. Apple's Content-Security-Policy can
  // block parts of it (styles, images from other hosts), so for the
  // music.apple.com document it's cut down to the rules about scripts and
  // connections (pageRules.ts).
  //
  // Also: songs you uploaded to your library (your own files) aren't streamed
  // like catalog songs; the player loads them straight from a URL on another
  // Apple server that sends no CORS header. Routed through Orchard's audio
  // engine (Web Audio), such a file comes out as pure silence. The page marks
  // those loads as CORS requests and we add the header here, so they play
  // (with EQ) instead of going silent.
  ses.webRequest.onHeadersReceived({ urls: ["https://*/*"] }, (details, callback) => {
    const isDoc = details.resourceType === "mainFrame" && details.url.startsWith("https://music.apple.com/");
    const isMedia = details.resourceType === "media";
    if (!isDoc && !isMedia) return callback({});
    const headers = { ...(details.responseHeaders ?? {}) };
    if (isDoc) {
      let apple: string[] = [];
      for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        if (lower === "content-security-policy") apple = apple.concat(headers[key]);
        if (lower === "content-security-policy" || lower === "content-security-policy-report-only") delete headers[key];
      }
      headers["Content-Security-Policy"] = [pageCsp(apple)];
    }
    if (isMedia && !details.url.startsWith(`${LOCAL_SCHEME_PREFIX}`)) {
      // Credentialed CORS for the page itself (cookies still go along, as they
      // did for the plain request).
      for (const k of Object.keys(headers)) if (/^access-control-allow-(origin|credentials)$/i.test(k)) delete headers[k];
      headers["Access-Control-Allow-Origin"] = [MUSIC_ORIGIN];
      headers["Access-Control-Allow-Credentials"] = ["true"];
    }
    callback({ responseHeaders: headers });
  });

  // Network diagnostics: log failed requests to Apple's servers (host, path,
  // Chromium error code) so connection problems can be traced to a cause.
  // Rate-limited so an outage doesn't flood the log.
  const netSeen = new Map<string, number>();
  ses.webRequest.onErrorOccurred({ urls: ["https://*.apple.com/*", "https://*.mzstatic.com/*"] }, (d) => {
    if (d.error === "net::ERR_ABORTED" || d.error === "net::ERR_BLOCKED_BY_CLIENT") return;
    let host = "?";
    let pathPart = "";
    try {
      const u = new URL(d.url);
      host = u.hostname;
      pathPart = u.pathname.split("/").slice(0, 3).join("/");
    } catch {
      /* ignore */
    }
    if (host === "xp.apple.com") return; // analytics; stubbed in the page
    const key = `${host} ${d.error}`;
    const now = Date.now();
    if (now - (netSeen.get(key) ?? 0) < 10_000) return;
    netSeen.set(key, now);
    const line = `network error: ${host}${pathPart} ${d.error}`;
    console.warn(`[orchard:net] ${line}`);
    if (/aod|itunes|play\.|mvod|amp-api/.test(host)) logEvent(line);
  });

  // Apple's own pages get what playing music and signing in need; anything
  // else, and any other site, is refused (pageRules.ts).
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const ok = mayRequest(permission, details.requestingUrl ?? wc?.getURL());
    if (!ok) console.log("[orchard] denied permission", permission, details.requestingUrl);
    callback(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => mayCheck(permission, requestingOrigin || wc?.getURL()));
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

// ---- diagnostics -----------------------------------------------------------
// A small log of crashes/reloads (userData/orchard-events.log) so a "the app
// closed and reopened" report can be traced to its cause.
let recovering = false;
function logEvent(msg: string): void {
  try {
    const file = path.join(app.getPath("userData"), "orchard-events.log");
    try {
      if (fs.statSync(file).size > 256 * 1024) fs.renameSync(file, file + ".old");
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* ignore */
  }
}

// ---- window position/size memory -------------------------------------------
type WindowState = { x?: number; y?: number; width: number; height: number; maximized?: boolean };
const windowStateFile = () => path.join(app.getPath("userData"), "window-state.json");
let miniMode = false;

function loadWindowState(): WindowState {
  const fallback: WindowState = { width: 1320, height: 860 };
  try {
    const s = JSON.parse(fs.readFileSync(windowStateFile(), "utf8")) as WindowState;
    if (!(s.width >= 400 && s.height >= 300)) return fallback;
    if (typeof s.x !== "number" || typeof s.y !== "number") return { ...fallback, ...s, x: undefined, y: undefined };
    // Only reuse the position if it's still on a connected monitor (the side
    // monitor might be unplugged): at least 120x80 of the title area visible.
    const visible = screen.getAllDisplays().some(({ workArea: a }) => {
      const w = Math.min(s.x! + s.width, a.x + a.width) - Math.max(s.x!, a.x);
      const h = Math.min(s.y! + 80, a.y + a.height) - Math.max(s.y!, a.y);
      return w >= 120 && h >= 40;
    });
    return visible ? s : { width: s.width, height: s.height, maximized: s.maximized };
  } catch {
    return fallback;
  }
}

function trackWindowState(win: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: WindowState | null = null;
  const capture = () => {
    if (win.isDestroyed() || miniMode || win.isMinimized() || win.isFullScreen()) return;
    const maximized = win.isMaximized();
    // While maximized keep the size it restores to.
    const b = maximized ? win.getNormalBounds() : win.getBounds();
    last = { x: b.x, y: b.y, width: b.width, height: b.height, maximized };
  };
  const write = () => {
    capture();
    if (!last) return;
    try {
      fs.writeFileSync(windowStateFile(), JSON.stringify(last));
    } catch {
      /* read-only profile; not worth failing over */
    }
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(write, 500);
  };
  for (const ev of ["resize", "move", "maximize", "unmaximize"] as const) win.on(ev as "resize", soon);
  win.on("close", write);
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === "darwin";
  const saved = loadWindowState();
  const win = new BrowserWindow({
    x: saved.x,
    y: saved.y,
    width: Math.max(940, saved.width),
    height: Math.max(620, saved.height),
    minWidth: 940,
    minHeight: 620,
    show: false,
    title: "Orchard",
    icon: assetPath(process.platform === "win32" ? "icon.ico" : "icon.png"),
    backgroundColor: BG_COLOR,
    titleBarStyle: "hidden",
    // Windows/Linux: keep native min/max/close buttons drawn over our UI.
    titleBarOverlay: isMac ? undefined : { color: "#00000000", symbolColor: "#d9d9e0", height: 48 }, // transparent: the ambient background shows through
    trafficLightPosition: isMac ? { x: 14, y: 13 } : undefined,
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep audio/timers running at full speed when minimized.
      backgroundThrottling: false,
    },
  });

  answerOnly(win.webContents);

  // Taskbar identity: pinning the running window makes a pin that relaunches
  // Orchard (not bare Electron), and launches group under that same pin.
  if (process.platform === "win32") {
    const relaunch = app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`;
    win.setAppDetails({
      appId: APP_ID,
      // Windows reads this itself and can't look inside app.asar, so the
      // installed app points at the icon built into its exe.
      appIconPath: app.isPackaged ? process.execPath : assetPath("icon.ico"),
      appIconIndex: 0,
      relaunchCommand: relaunch,
      relaunchDisplayName: "Orchard",
    });
  }

  if (saved.maximized) win.maximize();
  trackWindowState(win);
  // Started with Windows "minimized to tray": stay hidden until the tray icon is clicked.
  win.once("ready-to-show", () => {
    if (!launchedHidden()) win.show();
  });
  win.on("close", (e) => {
    if (shouldHideOnClose()) {
      e.preventDefault();
      win.hide();
      return;
    }
    // Make sure what the page saved on its way out (queue position) reaches the disk.
    setTimeout(() => {
      try {
        win.webContents.session.flushStorageData();
      } catch {
        /* window already gone */
      }
    }, 300);
    // Belt and braces: if anything still holds the window open, close it anyway.
    setTimeout(() => {
      if (!win.isDestroyed()) {
        logEvent("window didn't close after 2.5s: forcing it");
        win.destroy();
      }
    }, 2500);
  });

  // Popups: Apple sign-in opens in a child window (same session so cookies stick).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppleHost(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: win,
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          backgroundColor: "#ffffff",
          titleBarStyle: "default",
          titleBarOverlay: false,
          // Same session as the main window (cookies), but no preload: the
          // sign-in page should run exactly as it would in Chrome.
          webPreferences: {
            partition: PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    openExternalSafely(url);
    return { action: "deny" };
  });

  // Sign-in diagnostics: log where the popup goes (path only - query strings
  // can carry tokens) and anything it prints, so failures show in the terminal.
  win.webContents.on("did-create-window", (child) => {
    const tag = "[orchard:popup]";

    // Sign-in completion: Apple's last redirect carries the Music User Token
    // in its URL. That page is supposed to hand the token to the main window,
    // but in Electron the hand-off can fail (e.g. ERR_HTTP2_PROTOCOL_ERROR).
    // So we take the token from the URL ourselves, store it the way
    // music.apple.com does (media-user-token cookie), and reload.
    let captured = false;
    const tryCapture = (url: string | undefined): boolean => {
      if (captured || !url) return false;
      const token = extractUserToken(url);
      if (!token) return false;
      captured = true;
      console.log(tag, "sign-in completed, storing session");
      void completeSignIn(win, child, token);
      return true;
    };
    const intercept = (event: { preventDefault(): void; url: string; isMainFrame: boolean }) => {
      if (tryCapture(event.url)) event.preventDefault();
      // This window has no address bar, so it stays on Apple's sites; links to others open in your browser.
      else if (event.isMainFrame && !isSignInHost(event.url)) {
        event.preventDefault();
        openExternalSafely(event.url);
      }
    };
    child.webContents.on("will-redirect", (event) => intercept(event));
    child.webContents.on("will-navigate", (event) => intercept(event));
    child.webContents.setWindowOpenHandler(({ url }) => {
      openExternalSafely(url);
      return { action: "deny" };
    });
    child.webContents.on("did-start-navigation", (event, url) => {
      const e = event as unknown as { url?: string };
      if (tryCapture(e.url ?? url)) child.webContents.stop();
    });

    const where = (url: string) => {
      try {
        const u = new URL(url);
        return `${u.host}${u.pathname}`;
      } catch {
        return url;
      }
    };
    child.webContents.on("did-navigate", (_e, url, code) => console.log(tag, "navigated", where(url), code));
    child.webContents.on("did-fail-load", (_e, code, desc, url) => console.log(tag, "failed", where(url), code, desc));
    child.webContents.on("console-message", (event) => {
      const e = event as unknown as { level?: string; message?: string };
      console.log(tag, "console", e.level ?? "", e.message ?? "");
    });
    child.webContents.on("did-finish-load", () => {
      child.webContents
        .executeJavaScript("String(!!window.opener)")
        .then((has) => console.log(tag, "has opener:", has, "at", where(child.webContents.getURL())))
        .catch(() => {});
    });
    child.on("closed", () => console.log(tag, "closed"));
  });

  // Never let the main window wander off music.apple.com.
  win.webContents.on("will-navigate", (event, url) => {
    if (!isMusicPage(url)) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });
  win.webContents.on("will-redirect", (event) => {
    if (!event.isMainFrame || isMusicPage(event.url)) return;
    // Also what a Wi-Fi sign-in page looks like: stay here and try again.
    event.preventDefault();
    logEvent("page redirected away from music.apple.com: stopped, retrying in 5s");
    setTimeout(() => !win.isDestroyed() && win.loadURL(APPLE_MUSIC_URL).catch(() => {}), 5000);
  });

  win.webContents.on("console-message", (event) => {
    const e = event as unknown as { level?: string; message?: string };
    const msg = e.message ?? "";
    if (e.level === "error" || msg.includes("[orchard]") || /authoriz/i.test(msg)) {
      console.log("[orchard:page]", e.level ?? "", msg.slice(0, 500));
    }
  });

  // Inject (or re-inject after reloads) our UI once Apple's document is ready.
  win.webContents.on("dom-ready", () => {
    if (!isMusicPage(win.webContents.getURL())) return;
    win.webContents
      .executeJavaScript(
        `window.addEventListener("message", (e) => {
           if (!/apple\.com$/.test(new URL(e.origin || "null", location.href).hostname)) return;
           const kind = typeof e.data === "string" ? "string(" + e.data.length + ")" : typeof e.data === "object" && e.data ? "keys:" + Object.keys(e.data).join(",") : typeof e.data;
           console.log("[orchard] message from", e.origin, kind);
         }, true); void 0;`,
        true
      )
      .catch(() => {});
    // Apple's analytics (xp.apple.com) retry over and over when they can't get
    // through, flooding the console with "XHR error". Answer them locally
    // instead: no network, no retries. Playback reporting is not affected.
    win.webContents.executeJavaScript(METRICS_STUB, true).catch(() => {});
    if (recovering) {
      recovering = false;
      win.webContents.executeJavaScript("window.__orchardRecovered = true; void 0", true).catch(() => {});
    }
    injectUi(win);
  });

  win.webContents.on("render-process-gone", (_e, details) => {
    console.error("[orchard] renderer gone:", details.reason);
    logEvent(`renderer gone: ${details.reason} (exit code ${details.exitCode})`);
    if (details.reason !== "clean-exit") {
      recovering = true; // the reloaded page resumes the music where it was
      setTimeout(() => !win.isDestroyed() && win.reload(), 600);
    }
  });
  // music.apple.com registers a "leave this page?" (beforeunload) handler while
  // music is playing. In a browser that shows a prompt; in Electron it silently
  // cancels the close, so the X button did nothing. Always allow the unload.
  win.webContents.on("will-prevent-unload", (event) => {
    logEvent("page tried to block closing (beforeunload): ignored");
    event.preventDefault();
  });
  win.on("unresponsive", () => logEvent("window unresponsive"));
  win.on("responsive", () => logEvent("window responsive again"));
  let loadedOnce = false;
  win.webContents.on("did-navigate", (_e, url) => {
    if (loadedOnce) logEvent(`page navigated: ${new URL(url).pathname}`);
    loadedOnce = true;
  });

  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const ctrl = input.control || input.meta;
    if ((ctrl && input.shift && input.key.toLowerCase() === "i") || input.key === "F12") {
      win.webContents.toggleDevTools();
      event.preventDefault();
    } else if (input.key === "F5" || (ctrl && input.key.toLowerCase() === "r")) {
      win.webContents.reload();
      event.preventDefault();
    }
  });

  // Offline at launch / network blip: keep retrying instead of a dead window.
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* ABORTED */) return;
    console.warn(`[orchard] failed to load ${url}: ${desc} (${code}) - retrying in 5s`);
    setTimeout(() => {
      if (!win.isDestroyed()) win.loadURL(APPLE_MUSIC_URL).catch(() => {});
    }, 5000);
  });

  win.loadURL(APPLE_MUSIC_URL).catch(() => {
    /* handled by did-fail-load */
  });
  if (wantsDevTools()) win.webContents.openDevTools({ mode: "detach" });
  return win;
}

/** Returns the musicUserToken from Apple's final sign-in redirect, if present. */
function extractUserToken(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.origin !== "https://authorize.music.apple.com") return null;
    return u.searchParams.get("musicUserToken");
  } catch {
    return null;
  }
}

async function completeSignIn(win: BrowserWindow, popup: BrowserWindow, token: string): Promise<void> {
  const ses = win.webContents.session;
  const sixMonths = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 180;
  try {
    // The cookie music.apple.com's web player reads to know you're signed in.
    await ses.cookies.set({
      url: "https://music.apple.com",
      name: "media-user-token",
      value: token,
      domain: ".music.apple.com",
      path: "/",
      secure: true,
      sameSite: "no_restriction",
      expirationDate: sixMonths,
    });
    await ses.cookies.flushStore();
  } catch (err) {
    console.error("[orchard] could not store sign-in:", err);
  }
  if (!popup.isDestroyed()) popup.close();
  if (win.isDestroyed()) return;

  // MusicKit keeps the user token in localStorage ("music.<app>.media-user-token";
  // the web player's app id is "ampwebplay"). Write it under every music.* prefix
  // we can find, so MusicKit sees us as signed in after a reload.
  const writeToken = `(() => {
    const t = ${JSON.stringify(token)};
    const prefixes = new Set(["music.ampwebplay."]);
    for (const k of Object.keys(localStorage)) {
      const m = k.match(/^(music\.[^.]+\.)/);
      if (m) prefixes.add(m[1]);
    }
    for (const p of prefixes) localStorage.setItem(p + "media-user-token", t);
    return [...prefixes].join(", ");
  })()`;
  try {
    const prefixes = await win.webContents.executeJavaScript(writeToken, true);
    console.log("[orchard] stored sign-in under:", prefixes);
  } catch (err) {
    console.error("[orchard] could not write token to storage:", err);
  }

  win.webContents.once("did-finish-load", () => {
    // Report (key names only, never values) whether MusicKit now sees the login.
    setTimeout(() => {
      if (win.isDestroyed()) return;
      win.webContents
        .executeJavaScript(
          `JSON.stringify({
             authorized: !!(window.MusicKit && MusicKit.getInstance && MusicKit.getInstance() && MusicKit.getInstance().isAuthorized),
             storageKeys: Object.keys(localStorage).filter(k => /music|token|itua|storefront/i.test(k)),
             cookieNames: document.cookie.split(";").map(c => c.split("=")[0].trim()).filter(Boolean)
           })`,
          true
        )
        .then((r) => console.log("[orchard] after sign-in:", r))
        .catch(() => {});
    }, 6000);
  });
  win.webContents.reload();
}

function injectUi(win: BrowserWindow): void {
  let code: string;
  try {
    code = fs.readFileSync(uiBundlePath(), "utf8");
  } catch (err) {
    console.error("[orchard] UI bundle missing - run `npm run build:ui`.", err);
    return;
  }
  win.webContents.executeJavaScript(code, true).catch((err: unknown) => {
    console.error("[orchard] UI injection failed:", err);
  });
}

// ---------------------------------------------------------------------------
// IPC (small, explicit surface - see preload.ts)
// ---------------------------------------------------------------------------

function registerIpc(): void {
  listen("orchard:status", (event) => {
    event.returnValue = {
      widevine: widevineStatus,
      platform: process.platform,
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    };
  });
  // Lyrics fallback (LRCLIB). Fetched here rather than in the page to avoid
  // cross-origin limits; only lrclib.net's API is reachable through this.
  // Text files from an allow-list (AutoEQ headphone correction profiles on GitHub).
  handle("orchard:fetch-text", async (_e, url: unknown) => {
    const u = new URL(String(url));
    if (u.protocol !== "https:" || u.hostname !== "raw.githubusercontent.com" || !u.pathname.startsWith("/jaakkopasanen/AutoEq/")) {
      throw new Error("Host not allowed");
    }
    const res = await net.fetch(u.toString(), { headers: { "User-Agent": `Orchard/${app.getVersion()}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  });
  handle("orchard:lrclib", async (_e, endpoint: unknown, params: unknown) => {
    if (endpoint !== "get" && endpoint !== "search") throw new Error("bad endpoint");
    const url = new URL(`https://lrclib.net/api/${endpoint}`);
    for (const [k, v] of Object.entries((params ?? {}) as Record<string, unknown>)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const res = await net.fetch(url.toString(), {
      headers: { "User-Agent": `Orchard/${app.getVersion()} (personal Apple Music client)` },
    });
    return { status: res.status, body: await res.text() };
  });
  // Settings → About → Reset everything: sign-in cookies and Apple's caches.
  // (The page itself clears Apple's local storage and databases first, keeping Orchard's own settings.)
  handle("orchard:reset-session", async () => {
    const ses = session.fromPartition(PARTITION);
    await ses.clearStorageData({ storages: ["cookies", "cachestorage", "serviceworkers", "shadercache"] });
    await ses.clearCache();
    logEvent("reset everything: cookies and caches cleared");
    return true;
  });
  setupBackups();
  // Settings → About: how much memory Orchard uses (null while its window isn't on screen).
  handle("orchard:memory", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && win.isVisible() && !win.isMinimized() ? memoryUse(app.getAppMetrics()) : null;
  });
  listen("orchard:open-external", (_e, url: unknown) => {
    if (typeof url === "string") openExternalSafely(url);
  });
  listen("orchard:toggle-devtools", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.webContents.toggleDevTools();
  });
  // Mini player: small, always on top; restores the previous size after.
  const normalBounds = new WeakMap<BrowserWindow, Electron.Rectangle & { maximized: boolean }>();
  listen("orchard:mini-player", (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    const overlay = (height: number) => {
      if (process.platform === "darwin") return;
      try {
        win.setTitleBarOverlay({ height });
      } catch {
        /* unsupported */
      }
    };
    if (on) {
      miniMode = true;
      if (win.isFullScreen()) win.setFullScreen(false);
      normalBounds.set(win, { ...win.getBounds(), maximized: win.isMaximized() });
      if (win.isMaximized()) win.unmaximize();
      win.setMinimumSize(320, 110);
      win.setSize(420, 150, true);
      win.setAlwaysOnTop(true, "floating");
      overlay(30);
    } else {
      win.setAlwaysOnTop(false);
      win.setMinimumSize(940, 620);
      setTimeout(() => (miniMode = false), 800); // after the restore animation
      overlay(48);
      const prev = normalBounds.get(win);
      if (prev) {
        win.setBounds(prev, true);
        if (prev.maximized) win.maximize();
      }
    }
  });
  listen("orchard:fullscreen", (event, on: unknown) => {
    BrowserWindow.fromWebContents(event.sender)?.setFullScreen(!!on);
  });
  listen("orchard:title-bar-color", (event, color: unknown, symbolColor: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || process.platform === "darwin") return;
    if (typeof color === "string" && typeof symbolColor === "string") {
      try {
        win.setTitleBarOverlay({ color, symbolColor });
      } catch {
        /* not supported on this platform */
      }
    }
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

// Allow MusicKit to start playback without a fresh click (e.g. auto-advance).
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
// Plain HTTPS (TCP) instead of QUIC/HTTP3 for Apple's servers. QUIC runs over
// UDP, which some routers, VPNs and antivirus firewalls silently drop or
// throttle, and that shows up as stalled song starts and audio segments that
// time out mid-song. TCP is what every network handles reliably.
app.commandLine.appendSwitch("disable-quic");
// Orchard never records video. Without this, the first song played makes the
// graphics process load every video encoder on the PC (about 100 MB).
app.commandLine.appendSwitch("disable-accelerated-video-encode");
app.userAgentFallback = chromeUserAgent();
registerLocalScheme();
const APP_ID = "dev.orchard.music";
if (process.platform === "win32") app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Launching Orchard again (shortcut, hotkey) brings the running window forward.
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  crashReporter.start({ uploadToServer: false }); // minidumps stay on this PC (userData/Crashpad)
  process.on("uncaughtException", (err) => {
    console.error("[orchard] uncaught:", err);
    logEvent(`main process error: ${err?.stack ?? err}`);
  });
  // A failed promise nobody awaited (IPC handler, fetch...): log it the same way.
  process.on("unhandledRejection", (reason) => {
    console.error("[orchard] unhandled rejection:", reason);
    logEvent(`main process unhandled rejection: ${(reason as Error)?.stack ?? reason}`);
  });
  app.on("before-quit", () => {
    try {
      session.defaultSession.flushStorageData();
      for (const w of BrowserWindow.getAllWindows()) w.webContents.session.flushStorageData();
    } catch {
      /* ignore */
    }
  });
  app.on("child-process-gone", (_e, d) => logEvent(`${d.type} process gone: ${d.reason} (exit code ${d.exitCode})`));

  app.whenReady().then(async () => {
    logEvent(`started v${app.getVersion()}`);
    Menu.setApplicationMenu(null);
    registerIpc();
    setupLastfm();

    // castLabs ECS: wait for the Widevine CDM to be installed/updated before
    // opening any window, otherwise playback falls back to 30s previews.
    try {
      await components.whenReady();
      const status = components.status();
      widevineStatus = { ok: true, detail: JSON.stringify(status) };
      console.log("[orchard] components ready:", status);
    } catch (err) {
      widevineStatus = { ok: false, detail: String(err) };
      console.error("[orchard] Widevine CDM unavailable:", err);
    }

    configureSession(session.fromPartition(PARTITION));
    setupLocalFiles(session.fromPartition(PARTITION), () => mainWindow);
    mainWindow = createMainWindow();
    mainWindow.on("closed", () => (mainWindow = null));
    setupDesktop(() => mainWindow);
    setupUpdates(() => mainWindow, logEvent);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
