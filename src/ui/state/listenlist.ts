/**
 * Listen List: artists you want to check out, kept inside Orchard instead of
 * following them (which crowds your library) or a spreadsheet.
 */
import { api, storefront } from "../musickit/bridge";
import { artistKey, pickSearchHit } from "../lib/artists";
import { parseArtistList, toCsv } from "../lib/listparse";
import { notify } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

export type ListStatus = "todo" | "listening" | "done";
export type ListArtist = {
  key: string;
  name: string;
  /** Apple Music catalog artist id, once matched. */
  id?: string;
  artwork?: string;
  genre?: string;
  note?: string;
  status: ListStatus;
  addedAt: number;
  doneAt?: number;
  source?: "manual" | "import" | "discover";
  /** We searched Apple Music and found no exact match. */
  unmatched?: boolean;
};

const KEY = "listenList.v1";
export const listStore = createStore({ items: loadSetting<ListArtist[]>(KEY, []) });

function save(items: ListArtist[]): void {
  listStore.set({ items });
  saveSetting(KEY, items);
}

export const onList = (name: string) => listStore.get().items.some((a) => a.key === artistKey(name));

export function addToList(a: { name: string; id?: string; artwork?: string; genre?: string; note?: string; source?: ListArtist["source"]; status?: ListStatus }): boolean {
  let key = artistKey(a.name);
  if (!key) return false;
  const items = listStore.get().items;
  if (a.id && items.some((x) => x.id === a.id)) return false;
  const sameName = items.find((x) => x.key === key);
  if (sameName) {
    // Two different artists can share a name: allow it when both are matched
    // to different Apple Music artists.
    if (!a.id || !sameName.id || sameName.id === a.id) return false;
    key = `${key}#${a.id}`;
    if (items.some((x) => x.key === key)) return false;
  }
  save([{ key, name: a.name, id: a.id, artwork: a.artwork, genre: a.genre, note: a.note, status: a.status ?? "todo", addedAt: Date.now(), source: a.source ?? "manual" }, ...items]);
  if (!a.id) void resolveMissing();
  return true;
}

export function removeFromList(key: string): void {
  save(listStore.get().items.filter((x) => x.key !== key));
}

export function updateListItem(key: string, patch: Partial<ListArtist>): void {
  save(
    listStore.get().items.map((x) =>
      x.key === key ? { ...x, ...patch, ...(patch.status === "done" && x.status !== "done" ? { doneAt: Date.now() } : {}) } : x
    )
  );
}

/** Import from a spreadsheet (CSV/TSV) or a plain list of names. */
export function importList(text: string): { added: number; skipped: number } {
  const rows = parseArtistList(text);
  let added = 0;
  const items = [...listStore.get().items];
  const have = new Set(items.map((x) => x.key));
  const now = Date.now();
  rows.forEach((r, i) => {
    const key = artistKey(r.name);
    if (!key || have.has(key)) return;
    have.add(key);
    // Keep the spreadsheet's order (first row = newest).
    items.push({ key, name: r.name, note: r.note, status: r.done ? "done" : "todo", addedAt: now - i, source: "import", ...(r.done ? { doneAt: now } : {}) });
    added++;
  });
  save(items);
  void resolveMissing();
  return { added, skipped: rows.length - added };
}

export function exportList(): string {
  return toCsv(listStore.get().items);
}

/** Match names to Apple Music artists (artwork, genre, links), a few at a time. */
let resolving = false;
export async function resolveMissing(): Promise<void> {
  if (resolving) return;
  resolving = true;
  try {
    for (;;) {
      const todo = listStore.get().items.filter((x) => !x.id && !x.unmatched).slice(0, 4);
      if (!todo.length) break;
      await Promise.all(
        todo.map(async (x) => {
          try {
            const page = await api(`/v1/catalog/${storefront()}/search`, { term: x.name, types: "artists", limit: 10 });
            const hits = page.results?.artists?.data ?? [];
            const id = pickSearchHit(
              x.name,
              hits.map((h) => ({ id: h.id, name: h.attributes?.name }))
            );
            const hit = hits.find((h) => h.id === id);
            updateListItem(x.key, hit ? { id: hit.id, artwork: hit.attributes?.artwork?.url, genre: hit.attributes?.genreNames?.[0], name: x.name } : { unmatched: true });
          } catch {
            updateListItem(x.key, { unmatched: true });
          }
        })
      );
    }
  } finally {
    resolving = false;
  }
}

export function addFromArtist(id: string, name: string, artwork?: string, genre?: string): void {
  if (addToList({ id, name, artwork, genre })) notify(`Added ${name} to your Listen List`, 2500);
  else notify(`${name} is already on your Listen List`, 2500);
}
