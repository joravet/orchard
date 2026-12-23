/**
 * Fast paging for big Apple Music lists (an 11,000-song playlist is 110 pages).
 *
 * Fetching pages one after another is what made big playlists take ~30s.
 * Here the first page is fetched (and shown) immediately, then the remaining
 * pages are fetched in parallel by offset, with retries for rate limits.
 *
 * Pure logic with an injectable `fetchPage`, so it's unit-tested in test/.
 */
import type { ApiPage, Resource } from "../musickit/types.ts";
import { splitNext } from "./queue.ts";

export type FetchPage = (path: string, params: Record<string, unknown>) => Promise<ApiPage>;

export type FastOptions = {
  limit?: number;
  concurrency?: number;
  /** Called with the contiguous items loaded so far (throttled), and the total if known. */
  onProgress?: (items: Resource[], total?: number) => void;
  /** Minimum ms between onProgress calls (the final call always fires). */
  progressInterval?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type ApiFailure = { status: number; code?: string; title?: string };
type ApiErrorItem = { status?: string | number; code?: string; title?: string };

/**
 * Did an Apple Music API call fail? Newer MusicKit (seen in 2646.9.0) no
 * longer throws for HTTP errors: `api.music()` resolves with
 * `{ status: 403, errors: [...], data: { errors: [...] } }`. Read as a normal
 * answer, that is "no data", which made every error look like an empty
 * library (empty sidebar, playlists cached as 0 songs). Returns the failure,
 * or null for a real answer.
 */
export function apiFailure(res: unknown): ApiFailure | null {
  if (!res || typeof res !== "object") return null;
  const r = res as { status?: unknown; errors?: ApiErrorItem[]; data?: { errors?: ApiErrorItem[]; data?: unknown } };
  const errs = Array.isArray(r.errors) ? r.errors : Array.isArray(r.data?.errors) ? r.data!.errors : undefined;
  const first = errs?.[0];
  const detail = { code: first?.code, title: first?.title };
  if (typeof r.status === "number" && r.status >= 400) return { status: r.status, ...detail };
  // No HTTP status to go by: an error list with no data is a failure.
  if (first && r.data?.data === undefined) return { status: Number(first.status) || 0, ...detail };
  return null;
}

/** The failure as a thrown error that the rest of Orchard understands (`status` for isNotFound / withRetry, text for logs). */
export function apiError(path: string, f: ApiFailure): Error & { status: number; errorCode?: string } {
  return Object.assign(new Error(`Apple Music ${f.status || "error"}${f.title ? ` ${f.title}` : ""}: ${path.split("?")[0]}`), { status: f.status, errorCode: f.code });
}

export function isNotFound(err: unknown): boolean {
  const e = err as { status?: number; errorCode?: string; message?: string } | undefined;
  return e?.status === 404 || /\b404\b|NOT_FOUND/i.test(`${e?.errorCode ?? ""} ${e?.message ?? String(err)}`);
}

/** Retries transient failures (429 rate limit, 5xx, network) with backoff: about 12 s of patience in all. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 6, baseDelay = 400): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (isNotFound(err)) throw err;
      lastErr = err;
      if (i < attempts - 1) await sleep(baseDelay * 2 ** i + Math.random() * 150);
    }
  }
  throw lastErr;
}

export async function fetchAllFast(
  fetchPage: FetchPage,
  path: string,
  params: Record<string, unknown> = {},
  options: FastOptions = {}
): Promise<Resource[]> {
  const limit = options.limit ?? 100;
  const concurrency = options.concurrency ?? 8;
  const interval = options.progressInterval ?? 200;
  const get = (p: string, q: Record<string, unknown>) => withRetry(() => fetchPage(p, q));

  const first = await get(path, { ...params, limit });
  const pages: (Resource[] | undefined)[] = [first.data ?? []];
  let total = first.meta?.total;

  const contiguous = (upTo = Infinity): Resource[] => {
    const out: Resource[] = [];
    for (let i = 0; i < pages.length && i < upTo; i++) {
      const p = pages[i];
      if (!p) break;
      out.push(...p);
    }
    return out;
  };

  let lastEmit = 0;
  const emit = (force = false) => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmit < interval) return;
    lastEmit = now;
    options.onProgress(contiguous(endIdx), total);
  };

  let endIdx = Infinity; // pages at index >= endIdx are past the end
  emit(true);

  if (!first.next || (first.data?.length ?? 0) === 0) {
    const only = pages[0]!;
    if (total !== undefined && only.length < total - Math.max(5, Math.floor(total * 0.01))) throw new IncompleteError(only.length, total);
    return only;
  }

  const next = splitNext(first.next);
  if (next.params.offset === undefined) {
    // Cursor-style paging can't be parallelised: follow links one by one.
    let page = first;
    while (page.next) {
      const n = splitNext(page.next);
      page = await get(n.path, { ...params, ...n.params });
      pages.push(page.data ?? []);
      emit();
    }
    emit(true);
    return contiguous();
  }

  const baseParams: Record<string, unknown> = { ...params, ...next.params };
  delete baseParams.offset;
  const step = (first.data ?? []).length || limit;
  const startOffset = Number(next.params.offset);
  if (total) endIdx = 1 + Math.ceil(Math.max(0, total - startOffset) / step);

  let nextIdx = 1;
  const worker = async () => {
    for (;;) {
      const idx = nextIdx++;
      if (idx >= endIdx) return;
      let data: Resource[];
      try {
        const page = await get(next.path, { ...baseParams, limit, offset: startOffset + (idx - 1) * step });
        data = page.data ?? [];
        if (total === undefined && page.meta?.total !== undefined) {
          total = page.meta.total;
          endIdx = Math.min(endIdx, 1 + Math.ceil(Math.max(0, total - startOffset) / step));
        }
        // No `next` link (or an empty page) marks the end of the list. Short
        // pages alone don't: Apple sometimes returns <100 mid-list.
        if (data.length === 0) endIdx = Math.min(endIdx, idx);
        else if (!page.next) endIdx = Math.min(endIdx, idx + 1);
      } catch (err) {
        if (!isNotFound(err)) throw err;
        data = [];
        endIdx = Math.min(endIdx, idx);
      }
      pages[idx] = data;
      emit();
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  const all = contiguous(endIdx);
  // Apple states the list's size on every page (meta.total). A list that
  // comes up short of it was cut off by a bad answer partway (a refused,
  // empty or missing page), never complete: fail rather than pass it off
  // as the whole list. (A few songs of slack for Apple's own counting.)
  if (total !== undefined && all.length < total - Math.max(5, Math.floor(total * 0.01))) {
    throw new IncompleteError(all.length, total);
  }
  total = total ?? all.length;
  emit(true);
  return all;
}

/** A list that loaded fewer items than Apple said it has. */
export class IncompleteError extends Error {
  readonly loaded: number;
  readonly total: number;
  constructor(loaded: number, total: number) {
    super(`Apple Music sent ${loaded.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} songs`);
    this.loaded = loaded;
    this.total = total;
  }
}
