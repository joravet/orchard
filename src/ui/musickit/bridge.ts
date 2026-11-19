/**
 * Connects to the MusicKit instance that music.apple.com configures for itself,
 * and wraps the Apple Music API with paging helpers.
 */
import { splitNext } from "../lib/queue";
import type { ApiPage, MusicKitInstance, Resource } from "./types";

type MusicKitGlobal = { getInstance?: () => MusicKitInstance | undefined };

let instance: MusicKitInstance | null = null;

/** Polls until Apple's page has configured MusicKit (usually < 2s). */
export function waitForMusicKit(timeoutMs = 90_000): Promise<MusicKitInstance> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const MK = (window as unknown as { MusicKit?: MusicKitGlobal }).MusicKit;
      try {
        const inst = MK?.getInstance?.();
        if (inst && inst.api && typeof inst.setQueue === "function") {
          instance = inst;
          resolve(inst);
          return;
        }
      } catch {
        /* not configured yet */
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("MusicKit did not load. Is music.apple.com reachable?"));
        return;
      }
      setTimeout(tick, 250);
    };
    tick();
  });
}

export function mk(): MusicKitInstance {
  if (!instance) throw new Error("MusicKit is not ready yet");
  return instance;
}

export function storefront(): string {
  return instance?.storefrontId || instance?.storefrontCountryCode || "us";
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export async function api(path: string, params: Record<string, unknown> = {}): Promise<ApiPage> {
  const res = await mk().api.music(path, params);
  return (res?.data ?? {}) as ApiPage;
}

/**
 * Follows `next` links until everything is loaded. This is the key to playing
 * whole playlists: the API returns at most 100 tracks per page, and queueing a
 * playlist by id alone can silently stop at the first page.
 */
export async function fetchAll(
  path: string,
  params: Record<string, unknown> = {},
  options: { max?: number; onPage?: (soFar: Resource[]) => void } = {}
): Promise<Resource[]> {
  const max = options.max ?? 20_000;
  const out: Resource[] = [];
  let page = await api(path, { limit: 100, ...params });
  for (;;) {
    out.push(...(page.data ?? []));
    options.onPage?.(out);
    if (!page.next || out.length >= max) break;
    const next = splitNext(page.next);
    // Keep caller params (e.g. include=) but let the server's offset win.
    page = await api(next.path, { ...params, ...next.params });
  }
  return out;
}

/** Loads one page at an offset - used for big library lists loaded on scroll. */
export async function fetchPage(
  path: string,
  offset: number,
  params: Record<string, unknown> = {}
): Promise<{ items: Resource[]; hasMore: boolean; total?: number }> {
  const page = await api(path, { limit: 100, offset, ...params });
  return { items: page.data ?? [], hasMore: !!page.next, total: page.meta?.total };
}
