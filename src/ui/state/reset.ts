/**
 * Settings → About → Troubleshooting.
 *
 *  - Reload library data: forget Orchard's saved copies of your library
 *    (playlists, albums, Home shelves, Friends) and load them fresh. Nothing
 *    else changes.
 *  - Reset everything: also sign out and clear Apple Music's own stored data
 *    and cookies, so the next start is a clean sign-in. Orchard's settings
 *    (EQ, fades, Home playlist...), your Listen List, New releases, queue and
 *    loudness measurements are kept.
 */
import { mk } from "../musickit/bridge";
import { cacheDeleteWhere } from "../lib/cache";
import { native } from "../native";

/** Orchard's saved copies of library data (IndexedDB "orchard-cache" keys). */
const isLibraryCopy = (key: string) => key.startsWith("v1:") || key.startsWith("library.") || key.startsWith("home.") || key.startsWith("social.");

export async function reloadLibraryData(): Promise<void> {
  const n = await cacheDeleteWhere(isLibraryCopy);
  console.info(`[orchard] reset: removed ${n} saved library copies; reloading`);
  location.reload();
}

export async function resetEverything(): Promise<void> {
  await cacheDeleteWhere((key) => isLibraryCopy(key) || key.startsWith("stats.")).catch(() => 0);
  try {
    await mk().unauthorize();
  } catch {
    /* already signed out / MusicKit not ready */
  }
  // Apple's own storage on this site. Orchard's keys ("orchard.…") stay.
  for (const key of Object.keys(localStorage)) if (!key.startsWith("orchard.")) localStorage.removeItem(key);
  sessionStorage.clear();
  const dbs = (await indexedDB.databases?.().catch(() => [])) ?? [];
  await Promise.all(
    dbs
      .filter((d) => d.name && d.name !== "orchard-cache")
      .map(
        (d) =>
          new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(d.name!);
            req.onsuccess = req.onerror = req.onblocked = () => resolve();
          })
      )
  );
  await native.resetSession?.().catch((err: unknown) => console.warn("[orchard] reset: couldn't clear cookies", err));
  console.info("[orchard] reset everything: reloading");
  location.reload();
}
