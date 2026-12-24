/**
 * Automatic backups (main/backup.ts writes the files). Saves Orchard's own
 * settings and the Listen List shortly after launch and after the list
 * changes. If the list is ever gone from the browser storage, the newest
 * backup that has one puts it back.
 */
import { native } from "../native";
import { LIST_KEY, listStore, replaceList, type ListArtist } from "./listenlist";

const PREFIX = "orchard.";

function snapshot(): string {
  const data: Record<string, string> = {};
  for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) data[key] = localStorage.getItem(key)!;
  return JSON.stringify({ savedAt: new Date().toISOString(), data });
}

async function restoreMissingList(): Promise<void> {
  // An emptied list is still there (as []); only a lost one is missing.
  if (localStorage.getItem(PREFIX + LIST_KEY) !== null) return;
  for (let i = 0; i < 30; i++) {
    const text = await native.backup!.read(i);
    if (text === null) return;
    try {
      const saved = (JSON.parse(text) as { data: Record<string, string> }).data[PREFIX + LIST_KEY];
      const items = saved ? (JSON.parse(saved) as ListArtist[]) : [];
      if (!Array.isArray(items) || !items.length) continue;
      if (listStore.get().items.length) return; // you added something meanwhile
      replaceList(items);
      console.info(`[orchard] backup: the Listen List was missing; restored ${items.length} artists`);
      return;
    } catch {
      /* a damaged file: try the one before it */
    }
  }
}

export async function startBackups(): Promise<void> {
  if (!native.backup) return;
  await restoreMissingList().catch((err) => console.warn("[orchard] backup: couldn't check for a restore", err));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void native.backup!.save(snapshot()).catch(() => false), ms);
  };
  save(10_000);
  listStore.subscribe(() => save(3000));
}
