/** What pages in Orchard's windows may do (plain logic, no Electron here, so it can be tested). */
import path from "node:path";

import { MUSIC_ORIGIN } from "./pageOrigin.ts";
export { MUSIC_ORIGIN };

const parse = (raw: string | undefined): URL | null => {
  try {
    return new URL(raw ?? "");
  } catch {
    return null;
  }
};

export const isMusicPage = (raw: string | undefined): boolean => parse(raw)?.origin === MUSIC_ORIGIN;

export function isAppleHost(raw: string | undefined): boolean {
  const u = parse(raw);
  return u?.protocol === "https:" && (u.hostname === "apple.com" || u.hostname.endsWith(".apple.com"));
}

/** Where the sign-in window may go. */
export function isSignInHost(raw: string | undefined): boolean {
  const u = parse(raw);
  return isAppleHost(raw) || (u?.protocol === "https:" && (u.hostname === "icloud.com" || u.hostname.endsWith(".icloud.com")));
}

// Used if Apple ever stops sending its own.
const SCRIPT_SRC = "script-src 'self' https://*.apple.com https://*.apple-mapkit.com blob: 'unsafe-eval'";

/**
 * Apple's Content-Security-Policy without the parts Orchard's interface needs
 * gone (styles, pictures, media from other hosts). What stays is what stops
 * injected code: only Apple's scripts run, never ones written into the page's
 * HTML, and the page can only talk to the servers Apple lists.
 */
export function pageCsp(apple: string[]): string {
  const rules = apple.join(";").split(";").map((d) => d.trim());
  const find = (name: string) => rules.find((d) => d.toLowerCase().startsWith(`${name} `));
  // An 'unsafe-inline' of Apple's would undo the point of it.
  const script = (find("script-src") ?? SCRIPT_SRC).replace(/\s'unsafe-inline'/gi, "");
  return [script, "script-src-attr 'none'", find("connect-src"), "object-src 'none'", "base-uri 'self'"].filter(Boolean).join("; ");
}

/**
 * Permissions Apple's pages get without asking: what playing music and signing
 * in use. Not the microphone, camera, location, reading the clipboard, devices,
 * or opening other apps.
 */
const ALLOWED = new Set(["fullscreen", "clipboard-sanitized-write", "mediaKeySystem", "notifications", "speaker-selection", "storage-access", "top-level-storage-access"]);
export const mayRequest = (permission: string, from: string | undefined): boolean => isAppleHost(from) && ALLOWED.has(permission);
/** "media" as a check only shows the names of the output devices; recording is a request. */
export const mayCheck = (permission: string, from: string | undefined): boolean => isAppleHost(from) && (ALLOWED.has(permission) || permission === "media");

/** \\server\share: just looking at one can send Windows sign-in details to that server. */
export const isNetworkPath = (p: string): boolean => /^[\\/]{2}/.test(p);
/** Apple Music's own import folder, by its name. */
export const isAutoAddFolder = (p: string): boolean => !isNetworkPath(p) && /^Automatically Add to/i.test(path.win32.basename(p));
