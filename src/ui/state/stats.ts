/**
 * Listening stats, from the summaries Apple Music keeps for your account (the
 * ones Replay is made of). They count your listening outside Orchard too.
 * Every period is saved, so past ones show at once and stay if Apple drops them.
 */
import { cacheDeleteWhere, cacheGet, cacheSet, slimTrack } from "../lib/cache";
import { isNotFound } from "../lib/paging";
import { isSettled, monthId, parsePeriod, readSummary, viewsFor, yearId, type PeriodId, type Summary } from "../lib/stats";
import { api, storefront } from "../musickit/bridge";
import type { Resource } from "../musickit/types";
import { createStore } from "./store";

const SAVE_KEY = "stats.v1";
const FRESH_MS = 60 * 60_000;

/** `summary: null`: Apple has nothing for this period. */
export type Saved = { at: number; summary: Summary | null; songs: Resource[] };

export const statsStore = createStore({
  periods: {} as Record<PeriodId, Saved>,
  /** The newest year Apple has. */
  latest: null as number | null,
  /** Asked at least once, so "no stats" is an answer and not a wait. */
  asked: false,
  loading: false,
  error: null as string | null,
});

let hydrated: Promise<void> | null = null;
/** Goes up on sign-out, so a load still running for that account saves nothing. */
let account = 0;
const hydrate = () =>
  (hydrated ??= cacheGet<{ latest: number | null; periods: Record<PeriodId, Saved> }>(SAVE_KEY).then((s) => {
    if (s?.periods) statsStore.set({ periods: { ...s.periods, ...statsStore.get().periods }, latest: s.latest });
  }));

/** Artist or album, with just what the page shows. */
const slimItem = (r: Resource): Resource => ({
  id: r.id,
  type: r.type,
  attributes: { name: r.attributes?.name, artistName: r.attributes?.artistName, artwork: r.attributes?.artwork ? { url: r.attributes.artwork.url } : undefined, playParams: r.attributes?.playParams },
});

async function songsOf(s: Summary, background: boolean): Promise<Resource[]> {
  if (!s.songs.length) return [];
  const page = await api(`/v1/catalog/${storefront()}/songs`, { ids: s.songs.map((x) => x.id).join(",") }, { background }).catch((err: unknown) => {
    if (isNotFound(err)) return { data: [] as Resource[] }; // none of the songs exist any more; the period itself is fine
    throw err;
  });
  return (page.data ?? []).map(slimTrack);
}

async function loadPeriod(id: PeriodId, force: boolean, background = false): Promise<void> {
  const whose = account;
  const old = statsStore.get().periods[id];
  // "Nothing yet" is never final: Apple can publish a period late.
  if (old && ((old.summary && isSettled(id, old.at)) || (!force && Date.now() - old.at < FRESH_MS))) return;
  let next: Saved;
  try {
    const page = await api(`/v1/me/music-summaries/${id}`, { views: viewsFor(id) }, { background });
    const raw = page.data?.[0];
    const s = raw ? readSummary(raw) : null;
    next = s ? { at: Date.now(), summary: { ...s, artists: s.artists.map((x) => ({ ...x, item: slimItem(x.item) })), albums: s.albums.map((x) => ({ ...x, item: slimItem(x.item) })) }, songs: await songsOf(s, background) } : { at: Date.now(), summary: null, songs: [] };
  } catch (err) {
    if (!isNotFound(err)) throw err;
    next = { at: Date.now(), summary: null, songs: [] };
  }
  // Apple forgetting a period isn't a reason to lose it here.
  if ((!next.summary && old?.summary) || whose !== account) return;
  statsStore.set({ periods: { ...statsStore.get().periods, [id]: next } });
}

/** A year and its months so far. */
async function loadYear(year: number, force: boolean): Promise<void> {
  await loadPeriod(yearId(year), force);
  if (!statsStore.get().periods[yearId(year)]?.summary) return;
  const now = new Date();
  const upTo = year === now.getFullYear() ? now.getMonth() + 1 : 12;
  const done = await Promise.allSettled(Array.from({ length: upTo }, (_, i) => loadPeriod(monthId(year, i + 1), force, true)));
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
}

let running: Promise<void> | null = null;
export function loadStats(force = false): Promise<void> {
  if (running) return running;
  const job = run(force).finally(() => running === job && (running = null));
  return (running = job);
}

async function run(force: boolean): Promise<void> {
  const whose = account;
  await hydrate();
  statsStore.set({ loading: true, error: null });
  try {
    const page = await api("/v1/me/music-summaries", { "filter[year]": "latest" }).catch((err: unknown) => {
      if (isNotFound(err)) return { data: [] as Resource[] };
      throw err;
    });
    const found = page.data?.[0] ? parsePeriod(page.data[0].id).year : null;
    if (found && whose === account) {
      statsStore.set({ latest: Math.max(found, statsStore.get().latest ?? 0) });
      await loadYear(found, force);
      // Earlier years, for as long as Apple has them.
      for (let y = found - 1; y > found - 6; y--) {
        if (whose !== account) break;
        await loadYear(y, false);
        if (!statsStore.get().periods[yearId(y)]?.summary) break;
      }
    }
  } catch (err) {
    console.warn("[orchard] couldn't load listening stats", err);
    if (whose === account) statsStore.set({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    if (whose === account) finish();
  }
}

/** Signed out: these are that account's stats, not the next one's. */
export async function forgetStats(): Promise<void> {
  account++;
  running = null;
  hydrated = Promise.resolve();
  statsStore.set({ periods: {}, latest: null, asked: false, loading: false, error: null });
  await cacheDeleteWhere((key) => key === SAVE_KEY);
}

function finish(): void {
  statsStore.set({ loading: false, asked: true });
  const { latest, periods } = statsStore.get();
  void cacheSet(SAVE_KEY, { latest, periods });
}
