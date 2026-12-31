/**
 * Local music files (main process):
 *   - scan folders the user picked and read tags (music-metadata)
 *   - serve audio + cover art to the page over `orchard-local://`
 *     (only files inside the chosen folders, only audio extensions)
 *   - "Import to Apple Music": copy files into Apple Music's auto-add folder
 *   - .lrc sidecar lyrics, show in Explorer
 */
import { app, dialog, nativeImage, protocol, shell, type BrowserWindow, type Session } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { handle, listen } from "./ipc";
import { isAutoAddFolder, MUSIC_ORIGIN } from "./pageRules";
import { parseRange } from "./range";

export const LOCAL_SCHEME = "orchard-local";
export const AUDIO_EXT = new Set([".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".oga", ".opus", ".webm", ".alac", ".aif", ".aiff"]);
const AUDIO_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".alac": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".webm": "audio/webm",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
};
/** Formats Chromium can decode (ALAC and AIFF can't be played here; import those to Apple Music). */
const PLAYABLE_CODECS = /mp3|mpeg|aac|mp4a|flac|pcm|wav|vorbis|opus/i;

export type LocalTrack = {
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

const CONFIG = () => path.join(app.getPath("userData"), "local-folders.json");
let folders: string[] = [];

function loadFolders(): void {
  try {
    folders = JSON.parse(fs.readFileSync(CONFIG(), "utf8"));
  } catch {
    folders = [];
  }
}
function saveFolders(): void {
  try {
    fs.writeFileSync(CONFIG(), JSON.stringify(folders, null, 2));
  } catch (err) {
    console.warn("[orchard] couldn't save local folders", err);
  }
}

// Files and folders you picked in a dialog or dropped on the window since
// Orchard started. The page can only name these, never any other path.
const picked = new Set<string>();
const pathKey = (p: string) => path.resolve(p).toLowerCase();
const remember = (paths: string[]): string[] => (paths.forEach((p) => picked.add(pathKey(p))), paths);
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((p): p is string => typeof p === "string") : []);
const onlyPicked = (x: unknown): string[] => strings(x).filter((p) => picked.has(pathKey(p)));

/** The import folder you chose yourself (kept here, so the page can't name another one). */
const IMPORT_FILE = () => path.join(app.getPath("userData"), "import-folder.json");
function chosenImportFolder(): string | null {
  try {
    const f = JSON.parse(fs.readFileSync(IMPORT_FILE(), "utf8")) as unknown;
    return typeof f === "string" ? f : null;
  } catch {
    return null;
  }
}
const isImportFolder = (f: unknown): f is string => typeof f === "string" && !!f && (f === chosenImportFolder() || isAutoAddFolder(f)) && fs.existsSync(f);

/** Is this path inside one of the chosen folders? (No serving arbitrary files.) */
function allowed(file: unknown): file is string {
  if (typeof file !== "string") return false;
  const abs = path.resolve(file);
  if (!AUDIO_EXT.has(path.extname(abs).toLowerCase())) return false;
  return folders.some((f) => {
    const rel = path.relative(path.resolve(f), abs);
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  });
}

async function walk(dir: string, out: string[], depth = 0): Promise<void> {
  if (depth > 12) return;
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, out, depth + 1);
    else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
}

async function readTags(file: string, stat: fs.Stats): Promise<LocalTrack> {
  const base: LocalTrack = {
    path: file,
    mtime: stat.mtimeMs,
    size: stat.size,
    title: path.basename(file, path.extname(file)),
    artist: "Unknown Artist",
    album: path.basename(path.dirname(file)),
    duration: 0,
    playable: !/\.(aiff?|alac)$/i.test(file),
  };
  try {
    const mm = await import("music-metadata");
    const meta = await mm.parseFile(file, { duration: true, skipCovers: true });
    const c = meta.common;
    const f = meta.format;
    const codec = f.codec ?? f.container;
    return {
      ...base,
      title: c.title || base.title,
      artist: c.artist || c.albumartist || base.artist,
      album: c.album || base.album,
      albumArtist: c.albumartist,
      track: c.track?.no ?? undefined,
      disc: c.disk?.no ?? undefined,
      year: c.year,
      genre: c.genre?.[0],
      duration: f.duration ?? 0,
      codec,
      container: f.container,
      lossless: f.lossless,
      sampleRate: f.sampleRate,
      bitsPerSample: f.bitsPerSample,
      bitrate: f.bitrate,
      playable: !!codec && PLAYABLE_CODECS.test(codec) && !/alac/i.test(codec),
    };
  } catch (err) {
    console.warn("[orchard] couldn't read tags:", file, err);
    return base;
  }
}

// --- cover art (cached, resized) ---------------------------------------------------
// Capped by total bytes, not entries: 3,000 covers at 600 px could be a few
// hundred MB in the main process. Least recently used covers go first.
const ART_CACHE_BYTES = 48 * 1024 * 1024;
const artCache = new Map<string, Buffer | null>();
let artBytes = 0;
function rememberArt(key: string, png: Buffer | null): void {
  const old = artCache.get(key);
  if (old) artBytes -= old.length;
  artCache.delete(key); // re-insert: Map order = least recently used first
  artCache.set(key, png);
  artBytes += png?.length ?? 0;
  for (const [k, v] of artCache) {
    if (artBytes <= ART_CACHE_BYTES && artCache.size <= 5000) break;
    artCache.delete(k);
    artBytes -= v?.length ?? 0;
  }
}
async function coverFor(file: string, size: number): Promise<Buffer | null> {
  // Per file: a folder of singles (e.g. Downloads) has a different cover for every song.
  const key = `${file}|${size}`;
  if (artCache.has(key)) {
    const hit = artCache.get(key)!;
    rememberArt(key, hit);
    return hit;
  }
  let png: Buffer | null = null;
  try {
    const mm = await import("music-metadata");
    const meta = await mm.parseFile(file, { duration: false, skipCovers: false });
    const pic = meta.common.picture?.[0];
    let img = pic ? nativeImage.createFromBuffer(Buffer.from(pic.data)) : null;
    if (!img || img.isEmpty()) {
      for (const name of ["cover.jpg", "cover.png", "folder.jpg", "front.jpg", "Cover.jpg", "Folder.jpg"]) {
        const p = path.join(path.dirname(file), name);
        if (fs.existsSync(p)) {
          img = nativeImage.createFromPath(p);
          if (!img.isEmpty()) break;
        }
      }
    }
    if (img && !img.isEmpty()) png = img.resize({ width: size, height: size, quality: "best" }).toJPEG(88);
  } catch {
    return null; // a read error may be temporary (file busy): don't remember it as "no cover"
  }
  rememberArt(key, png);
  return png;
}

// --- Apple Music auto-add folder ----------------------------------------------------
function importCandidates(): string[] {
  const music = app.getPath("music");
  return [
    path.join(music, "Apple Music", "Media", "Automatically Add to Apple Music"),
    path.join(music, "Apple Music", "Automatically Add to Apple Music"),
    path.join(music, "iTunes", "iTunes Media", "Automatically Add to iTunes"),
    path.join(music, "iTunes", "iTunes Music", "Automatically Add to iTunes"),
  ];
}

async function findImportFolder(): Promise<string | null> {
  for (const c of importCandidates()) if (fs.existsSync(c)) return c;
  // Look a few levels into Music for any "Automatically Add to …" folder.
  const music = app.getPath("music");
  const queue: { dir: string; depth: number }[] = [{ dir: music, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (/^Automatically Add to/i.test(e.name)) return full;
      if (depth < 3) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}

async function uniqueTarget(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  let target = path.join(dir, name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${stem} (${i})${ext}`);
  return target;
}

async function collectAudio(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    try {
      const st = await fsp.stat(p);
      if (st.isDirectory()) await walk(p, out);
      else if (AUDIO_EXT.has(path.extname(p).toLowerCase())) out.push(p);
    } catch {
      /* skip */
    }
  }
  return out;
}

// --- registration ---------------------------------------------------------------------

export function registerLocalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true, corsEnabled: true } },
  ]);
}

export function setupLocalFiles(ses: Session, getWindow: () => BrowserWindow | null): void {
  loadFolders();

  // orchard-local://file/<encoded path>   orchard-local://art/<encoded path>?s=300
  ses.protocol.handle(LOCAL_SCHEME, async (req) => {
    const url = new URL(req.url);
    const file = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!allowed(file)) return new Response("Not allowed", { status: 403 });
    if (url.hostname === "art") {
      const size = Math.min(1200, Math.max(32, Number(url.searchParams.get("s")) || 300));
      const img = await coverFor(file, size);
      return img
        ? new Response(new Uint8Array(img), { headers: { "content-type": "image/jpeg", "cache-control": "max-age=86400", "access-control-allow-origin": MUSIC_ORIGIN } })
        : new Response("No cover", { status: 404 });
    }
    // Audio. A part of the file must say which part it is (206 + Content-Range),
    // or Chromium can't seek: it starts over at 0:00. (net.fetch of a file://
    // address sends the part without saying so.) The CORS header lets Orchard's
    // audio engine (Web Audio) process the sound.
    let size: number;
    try {
      size = (await fsp.stat(file)).size;
    } catch {
      return new Response("Not found", { status: 404, headers: { "access-control-allow-origin": MUSIC_ORIGIN } });
    }
    const headers: Record<string, string> = {
      "access-control-allow-origin": MUSIC_ORIGIN,
      "accept-ranges": "bytes",
      "content-type": AUDIO_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    };
    const range = parseRange(req.headers.get("range"), size);
    if (range === "invalid") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    headers["content-length"] = String(end - start + 1);
    if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
    const body = size ? (Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream<Uint8Array>) : null;
    return new Response(body, { status: range ? 206 : 200, headers });
  });

  handle("orchard:local:folders", () => folders);
  handle("orchard:local:add-folder", async () => {
    const win = getWindow();
    const res = await (win ? dialog.showOpenDialog(win, { properties: ["openDirectory", "multiSelections"], title: "Add music folders" }) : dialog.showOpenDialog({ properties: ["openDirectory", "multiSelections"] }));
    if (res.canceled) return folders;
    for (const f of remember(res.filePaths)) if (!folders.includes(f)) folders.push(f);
    saveFolders();
    return folders;
  });
  handle("orchard:local:remove-folder", (_e, folder: string) => {
    folders = folders.filter((f) => f !== folder);
    saveFolders();
    return folders;
  });
  // From the preload script, for a file you dropped on the window.
  listen("orchard:local:dropped", (_e, file: unknown) => {
    if (typeof file === "string" && path.isAbsolute(file)) remember([file]);
  });
  handle("orchard:local:add-paths", async (_e, paths: unknown) => {
    // Dropped folders become library folders; dropped files add their folder.
    for (const p of onlyPicked(paths)) {
      try {
        const st = await fsp.stat(p);
        const dir = st.isDirectory() ? p : path.dirname(p);
        const covered = folders.some((f) => {
          const rel = path.relative(path.resolve(f), path.resolve(dir));
          return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
        });
        if (!covered) folders.push(dir);
      } catch {
        /* skip */
      }
    }
    saveFolders();
    return folders;
  });

  handle("orchard:local:scan", async (event, known: Record<string, { mtime: number; size: number }>) => {
    const files: string[] = [];
    for (const f of folders) await walk(f, files);
    const out: LocalTrack[] = [];
    const reuse = new Set<string>();
    let done = 0;
    const queue = [...files];
    const worker = async () => {
      while (queue.length) {
        const file = queue.shift()!;
        try {
          const st = await fsp.stat(file);
          const k = known?.[file];
          if (k && k.mtime === st.mtimeMs && k.size === st.size) reuse.add(file);
          else out.push(await readTags(file, st));
        } catch {
          /* vanished */
        }
        if (++done % 25 === 0 || done === files.length) event.sender.send("orchard:local:progress", done, files.length);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return { changed: out, unchanged: [...reuse], total: files.length };
  });

  handle("orchard:local:lrc", async (_e, file: unknown) => {
    if (!allowed(file)) return null;
    const lrc = file.slice(0, file.length - path.extname(file).length) + ".lrc";
    try {
      return await fsp.readFile(lrc, "utf8");
    } catch {
      return null;
    }
  });
  listen("orchard:local:show", (_e, file: unknown) => {
    if (allowed(file) && fs.existsSync(file)) shell.showItemInFolder(file);
  });

  // --- importing into Apple Music ---
  handle("orchard:local:import-folder", async (_e, preferred: unknown) => {
    const chosen = chosenImportFolder();
    if (isImportFolder(chosen)) return chosen;
    return isImportFolder(preferred) ? preferred : findImportFolder();
  });
  handle("orchard:local:pick-import-folder", async () => {
    const win = getWindow();
    const opts = { properties: ["openDirectory"] as "openDirectory"[], title: "Choose Apple Music's “Automatically Add to Apple Music” folder", defaultPath: app.getPath("music") };
    const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
    if (res.canceled) return null;
    const folder = res.filePaths[0];
    try {
      fs.writeFileSync(IMPORT_FILE(), JSON.stringify(folder));
    } catch (err) {
      console.warn("[orchard] couldn't save the import folder", err);
    }
    return folder;
  });
  handle("orchard:local:pick-files", async () => {
    const win = getWindow();
    const opts = {
      properties: ["openFile", "multiSelections"] as ("openFile" | "multiSelections")[],
      title: "Choose songs to add",
      filters: [{ name: "Audio", extensions: [...AUDIO_EXT].map((e) => e.slice(1)) }],
    };
    const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
    return res.canceled ? [] : remember(res.filePaths);
  });
  handle("orchard:local:import", async (event, paths: unknown, folder: unknown) => {
    if (!isImportFolder(folder)) throw new Error("Apple Music's auto-add folder wasn't found.");
    const files = await collectAudio(strings(paths).filter((p) => picked.has(pathKey(p)) || allowed(p)));
    let copied = 0;
    const failed: string[] = [];
    for (const f of files) {
      try {
        await fsp.copyFile(f, await uniqueTarget(folder, path.basename(f)));
        copied++;
        if (copied % 10 === 0) event.sender.send("orchard:local:import-progress", copied, files.length);
      } catch (err) {
        failed.push(`${path.basename(f)}: ${(err as Error).message}`);
      }
    }
    return { copied, total: files.length, failed };
  });
  handle("orchard:local:count-audio", async (_e, paths: unknown) => (await collectAudio(onlyPicked(paths))).length);
}
