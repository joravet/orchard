/**
 * Local Files library: folders you pick, scanned by the main process, cached
 * in IndexedDB and shown as resource-like tracks ("local-songs").
 */
import { useSyncExternalStore } from "react";
import { cacheGet, cacheSet } from "../lib/cache";
import { localArtUrl, native, type LocalTrackInfo } from "../native";
import type { Resource } from "../musickit/types";
import { notify } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";
import { readCache } from "./collections";
import { libraryStore } from "./membership";
import { songKey } from "../lib/artists";
import { closeModal, openModal } from "../components/Modal";

const CACHE_KEY = "local:v1";

export const localStore = createStore({
  available: !!native.local,
  folders: [] as string[],
  tracks: [] as LocalTrackInfo[],
  loaded: false,
  scanning: false,
  progress: { done: 0, total: 0 },
  importFolder: loadSetting<string | null>("local.importFolder", null),
});

/** Stable id for a file path. */
export function localId(p: string): string {
  let h = 2166136261;
  for (let i = 0; i < p.length; i++) h = Math.imul(h ^ p.charCodeAt(i), 16777619);
  return `local:${(h >>> 0).toString(36)}:${p.length}`;
}

const byId = new Map<string, LocalTrackInfo>();
export const localTrackById = (id: string) => byId.get(id);

/** Short quality label: "FLAC 24/96", "MP3 320". */
export function qualityLabel(t: LocalTrackInfo): string {
  const codec = (t.codec ?? t.container ?? "").replace(/MPEG 1 Layer 3/i, "MP3").replace(/MPEG-4\/AAC|mp4a.*/i, "AAC").split(" ")[0].toUpperCase();
  if (t.lossless && t.sampleRate) return `${codec} ${t.bitsPerSample ?? 16}/${+(t.sampleRate / 1000).toFixed(1)}`;
  if (t.bitrate) return `${codec} ${Math.round(t.bitrate / 1000)}`;
  return codec;
}

export function toResource(t: LocalTrackInfo): Resource {
  const id = localId(t.path);
  return {
    id,
    type: "local-songs",
    href: t.path,
    attributes: {
      name: t.title,
      artistName: t.artist,
      albumName: t.album,
      durationInMillis: Math.round(t.duration * 1000),
      trackNumber: t.track,
      discNumber: t.disc,
      releaseDate: t.year ? String(t.year) : undefined,
      genreNames: t.genre ? [t.genre] : undefined,
      artwork: { url: localArtUrl(t.path, 300) },
      // Marks the track as playable for the shared list components.
      playParams: t.playable ? { id, kind: "local" } : undefined,
    },
  };
}

export const isLocal = (r: Resource | undefined | null) => r?.type === "local-songs";

/** localArtFor as a hook: re-renders once your local library finishes loading. */
export function useLocalArtFor(title: string | undefined, artist: string | undefined, size = 300): string | undefined {
  useSyncExternalStore(localStore.subscribe, () => localStore.get().tracks);
  return localArtFor(title, artist, size);
}

/**
 * Cover art from your local files for a song with the same title and artist.
 * Songs you imported into Apple Music often have no artwork there (uploads),
 * but the file on disk does.
 */
let artIndexFor: LocalTrackInfo[] | null = null;
const artIndex = new Map<string, string>();
export function localArtFor(title: string | undefined, artist: string | undefined, size = 300): string | undefined {
  if (!title) return undefined;
  const tracks = localStore.get().tracks;
  if (!tracks.length) return undefined;
  if (artIndexFor !== tracks) {
    artIndex.clear();
    for (const t of tracks) {
      artIndex.set(songKey(t.title, t.artist), t.path);
      if (t.albumArtist) artIndex.set(songKey(t.title, t.albumArtist), t.path);
    }
    artIndexFor = tracks;
  }
  const path = artIndex.get(songKey(title, artist)) ?? artIndex.get(songKey(title, artist?.split(/\s*(?:,|&|feat\.?|ft\.)\s*/i)[0]));
  return path ? localArtUrl(path, size) : undefined;
}

function index(tracks: LocalTrackInfo[]): void {
  byId.clear();
  for (const t of tracks) byId.set(localId(t.path), t);
}

const sortTracks = (list: LocalTrackInfo[]) =>
  [...list].sort(
    (a, b) =>
      (a.albumArtist ?? a.artist).localeCompare(b.albumArtist ?? b.artist, undefined, { sensitivity: "base" }) ||
      a.album.localeCompare(b.album, undefined, { sensitivity: "base" }) ||
      (a.disc ?? 1) - (b.disc ?? 1) ||
      (a.track ?? 0) - (b.track ?? 0) ||
      a.title.localeCompare(b.title)
  );

export async function loadLocal(): Promise<void> {
  if (!native.local || localStore.get().loaded) return;
  const [cached, folders] = await Promise.all([cacheGet<LocalTrackInfo[]>(CACHE_KEY), native.local.folders()]);
  const tracks = cached ?? [];
  index(tracks);
  localStore.set({ tracks, folders, loaded: true });
  if (folders.length) void rescan();
}

let scanning: Promise<void> | null = null;
export function rescan(): Promise<void> {
  if (!native.local) return Promise.resolve();
  scanning ??= (async () => {
    const bridge = native.local!;
    localStore.set({ scanning: true, progress: { done: 0, total: 0 } });
    const off = bridge.onProgress((done, total) => localStore.set({ progress: { done, total } }));
    try {
      const prev = localStore.get().tracks;
      const known: Record<string, { mtime: number; size: number }> = {};
      for (const t of prev) known[t.path] = { mtime: t.mtime, size: t.size };
      const res = await bridge.scan(known);
      const keep = new Set(res.unchanged);
      const tracks = sortTracks([...prev.filter((t) => keep.has(t.path)), ...res.changed]);
      index(tracks);
      localStore.set({ tracks });
      await cacheSet(CACHE_KEY, tracks);
    } catch (err) {
      notify(`Couldn't scan your music folders: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      off();
      localStore.set({ scanning: false });
      scanning = null;
    }
  })();
  return scanning;
}

export async function addFolder(): Promise<void> {
  if (!native.local) return;
  const folders = await native.local.addFolder();
  localStore.set({ folders });
  await rescan();
}

export async function removeFolder(folder: string): Promise<void> {
  if (!native.local) return;
  const folders = await native.local.removeFolder(folder);
  localStore.set({ folders });
  await rescan();
}

export async function addPaths(paths: string[]): Promise<void> {
  if (!native.local) return;
  const folders = await native.local.addPaths(paths);
  localStore.set({ folders });
  await rescan();
}

// --- Import into Apple Music ------------------------------------------------------------

export async function ensureImportFolder(ask = true): Promise<string | null> {
  if (!native.local) return null;
  const found = await native.local.importFolder(localStore.get().importFolder ?? undefined);
  if (found) {
    setImportFolder(found);
    return found;
  }
  if (!ask) return null;
  notify("Couldn't find Apple Music's “Automatically Add to Apple Music” folder. Please pick it (usually in Music › Apple Music › Media).", 8000);
  const picked = await native.local.pickImportFolder();
  if (picked) setImportFolder(picked);
  return picked;
}

export function setImportFolder(folder: string | null): void {
  localStore.set({ importFolder: folder });
  saveSetting("local.importFolder", folder);
}

/** Every "title|artist" in your Apple Music playlists we have cached (for duplicate checks). */
async function appleMusicSongKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const p of libraryStore.get().playlists) {
    const c = await readCache("playlist", p.id);
    for (const t of c?.tracks ?? []) keys.add(songKey(t.attributes?.name, t.attributes?.artistName));
  }
  return keys;
}

/** Ask what to do when some songs already seem to be in Apple Music. */
function askAboutDuplicates(dupes: LocalTrackInfo[], fresh: number): Promise<"new" | "all" | "cancel"> {
  return new Promise((resolve) => {
    let done = false;
    const pick = (v: "new" | "all" | "cancel") => {
      if (done) return;
      done = true;
      closeModal();
      resolve(v);
    };
    openModal({
      title: `${dupes.length} already in Apple Music`,
      onClose: () => pick("cancel"),
      body: (
        <div className="modal-text">
          <p>These look like songs already in your Apple Music playlists. Importing them again would add duplicates to your library:</p>
          <ul className="dupe-list">
            {dupes.slice(0, 8).map((t) => (
              <li key={t.path}>
                {t.title} <span className="muted">· {t.artist}</span>
              </li>
            ))}
            {dupes.length > 8 && <li className="muted">…and {dupes.length - 8} more</li>}
          </ul>
        </div>
      ),
      footer: (
        <>
          <button className="btn" onClick={() => pick("cancel")}>
            Cancel
          </button>
          <button className="btn" onClick={() => pick("all")}>
            Import all anyway
          </button>
          <button className="btn btn-primary" autoFocus disabled={!fresh} onClick={() => pick("new")}>
            {fresh ? `Import only the ${fresh} new` : "Nothing new to import"}
          </button>
        </>
      ),
    });
  });
}

/** Copy files/folders into Apple Music's auto-add folder (Apple Music imports & uploads them). */
export async function importToAppleMusic(paths: string[]): Promise<void> {
  if (!native.local || !paths.length) return;
  // Skip songs that are already in Apple Music (when we know their tags).
  const known = new Map(localStore.get().tracks.map((t) => [t.path, t]));
  const tagged = paths.map((p) => known.get(p)).filter((t): t is LocalTrackInfo => !!t);
  if (tagged.length) {
    const keys = await appleMusicSongKeys();
    const dupes = tagged.filter((t) => keys.has(songKey(t.title, t.artist)));
    if (dupes.length) {
      const choice = await askAboutDuplicates(dupes, paths.length - dupes.length);
      if (choice === "cancel") return;
      if (choice === "new") {
        const skip = new Set(dupes.map((t) => t.path));
        paths = paths.filter((p) => !skip.has(p));
        if (!paths.length) return;
      }
    }
  }
  const folder = await ensureImportFolder();
  if (!folder) return;
  try {
    const res = await native.local.import(paths, folder);
    if (!res.total) return notify("No audio files there.");
    notify(
      res.failed.length
        ? `Sent ${res.copied} of ${res.total} songs to Apple Music. ${res.failed.length} failed.`
        : `Sent ${res.copied} song${res.copied === 1 ? "" : "s"} to Apple Music. Keep the Apple Music app open; they'll appear in your library once it syncs.`,
      6000
    );
  } catch (err) {
    notify(`Couldn't import: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function pickAndImport(): Promise<void> {
  if (!native.local) return;
  const files = await native.local.pickFiles();
  if (files.length) await importToAppleMusic(files);
}
