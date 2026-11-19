/**
 * Last.fm (main process): signs API calls with your API secret so it never
 * reaches the web page, and stores the session key in Orchard's data folder.
 *
 * Desktop auth flow: auth.getToken -> user approves in the browser ->
 * auth.getSession. Docs: https://www.last.fm/api/desktopauth
 */
import { app, ipcMain, net, shell } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const API = "https://ws.audioscrobbler.com/2.0/";
type Creds = { apiKey: string; secret: string; session?: string; user?: string };
const FILE = () => path.join(app.getPath("userData"), "lastfm.json");

function load(): Creds | null {
  try {
    return JSON.parse(fs.readFileSync(FILE(), "utf8"));
  } catch {
    return null;
  }
}
function save(c: Creds | null): void {
  try {
    if (c) fs.writeFileSync(FILE(), JSON.stringify(c, null, 2));
    else fs.rmSync(FILE(), { force: true });
  } catch (err) {
    console.warn("[orchard] couldn't save Last.fm settings", err);
  }
}

/** api_sig: md5 of all params (sorted, name+value, no format/callback) + secret. */
export function signature(params: Record<string, string>, secret: string): string {
  const base = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback")
    .sort()
    .map((k) => k + params[k])
    .join("");
  return crypto.createHash("md5").update(base + secret, "utf8").digest("hex");
}

async function call(method: string, params: Record<string, string>, opts: { signed?: boolean; post?: boolean } = {}): Promise<Record<string, unknown>> {
  const c = load();
  if (!c?.apiKey) throw new Error("Last.fm isn't set up.");
  const p: Record<string, string> = { ...params, method, api_key: c.apiKey };
  if (opts.signed) {
    if (c.session && !p.token) p.sk = c.session;
    p.api_sig = signature(p, c.secret);
  }
  p.format = "json";
  const body = new URLSearchParams(p).toString();
  const res = opts.post
    ? await net.fetch(API, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": `Orchard/${app.getVersion()}` }, body })
    : await net.fetch(`${API}?${body}`, { headers: { "user-agent": `Orchard/${app.getVersion()}` } });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (json.error) throw Object.assign(new Error(String(json.message ?? `Last.fm error ${json.error}`)), { code: json.error });
  if (!res.ok) throw new Error(`Last.fm HTTP ${res.status}`);
  return json;
}

let pendingToken: string | null = null;

export function setupLastfm(): void {
  ipcMain.handle("orchard:lastfm:status", () => {
    const c = load();
    return { configured: !!c?.apiKey, connected: !!c?.session, user: c?.user ?? null, apiKey: c?.apiKey ?? "" };
  });
  ipcMain.handle("orchard:lastfm:configure", (_e, apiKey: string, secret: string) => {
    const prev = load();
    save({ apiKey: apiKey.trim(), secret: secret.trim(), ...(prev?.apiKey === apiKey.trim() ? { session: prev.session, user: prev.user } : {}) });
    return true;
  });
  // Step 1: get a token and open Last.fm's approval page.
  ipcMain.handle("orchard:lastfm:begin", async () => {
    const res = (await call("auth.getToken", {}, { signed: true })) as { token?: string };
    if (!res.token) throw new Error("Last.fm didn't return a token.");
    pendingToken = res.token;
    const c = load()!;
    await shell.openExternal(`https://www.last.fm/api/auth/?api_key=${encodeURIComponent(c.apiKey)}&token=${encodeURIComponent(res.token)}`);
    return true;
  });
  // Step 2: after approving in the browser, trade the token for a session.
  ipcMain.handle("orchard:lastfm:finish", async () => {
    if (!pendingToken) throw new Error("Start the connection first.");
    const res = (await call("auth.getSession", { token: pendingToken }, { signed: true })) as { session?: { key: string; name: string } };
    if (!res.session?.key) throw new Error("Not approved yet. Approve Orchard on the Last.fm page, then try again.");
    const c = load()!;
    save({ ...c, session: res.session.key, user: res.session.name });
    pendingToken = null;
    return { user: res.session.name };
  });
  ipcMain.handle("orchard:lastfm:disconnect", () => {
    const c = load();
    if (c) save({ apiKey: c.apiKey, secret: c.secret });
    return true;
  });
  /** Generic call for the page: scrobbles, now playing, love, similar artists... */
  ipcMain.handle("orchard:lastfm:call", (_e, method: string, params: Record<string, string>, opts: { signed?: boolean; post?: boolean }) => {
    const allowed = /^(track\.(scrobble|updateNowPlaying|love|unlove|getInfo)|artist\.(getSimilar|getInfo|getTopTracks)|user\.(getTopArtists|getRecentTracks|getInfo))$/;
    if (!allowed.test(method)) throw new Error(`Method not allowed: ${method}`);
    return call(method, params, opts);
  });
}
