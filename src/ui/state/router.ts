/**
 * In-app navigation with tabs. Each tab has its own back/forward history;
 * `stack`/`index` mirror the active tab so most code doesn't care about tabs.
 */
import { createStore, loadSetting, saveSetting } from "./store";
import type { Resource } from "../musickit/types";

export type Route =
  | { name: "home" }
  | { name: "search"; term: string }
  | { name: "playlist"; id: string }
  | { name: "album"; id: string; highlight?: string }
  | { name: "artist"; id: string }
  | { name: "artistView"; id: string; view: string; title: string }
  | { name: "songs" }
  | { name: "albums" }
  | { name: "artists" }
  | { name: "playlists" }
  | { name: "settings" }
  | { name: "new" }
  | { name: "local" }
  | { name: "listen" }
  | { name: "stats" }
  | { name: "friends" }
  | { name: "friend"; id: string };

export type NavAction = "push" | "replace" | "back" | "forward" | "tab";
export type Tab = { id: number; stack: Route[]; index: number };

type RouterState = {
  tabs: Tab[];
  active: number;
  action: NavAction;
  /** Mirrors of the active tab. */
  stack: Route[];
  index: number;
};

let nextTabId = 1;
const makeTab = (route: Route = { name: "home" }): Tab => ({ id: nextTabId++, stack: [route], index: 0 });

function initialState(): RouterState {
  const saved = loadSetting<{ routes: Route[]; active: number } | null>("tabs", null);
  const tabs = saved?.routes?.length ? saved.routes.map((r) => makeTab(r)) : [makeTab()];
  const active = Math.min(Math.max(0, saved?.active ?? 0), tabs.length - 1);
  return { tabs, active, action: "push", stack: tabs[active].stack, index: tabs[active].index };
}

export const routerStore = createStore<RouterState>(initialState());

function commit(tabs: Tab[], active: number, action: NavAction): void {
  const t = tabs[active];
  routerStore.set({ tabs, active, action, stack: t.stack, index: t.index });
  // Remember open tabs (current page of each) across restarts.
  saveSetting("tabs", { routes: tabs.map((x) => x.stack[x.index]), active });
}

function updateActive(fn: (t: Tab) => Tab, action: NavAction): void {
  const { tabs, active } = routerStore.get();
  const next = [...tabs];
  next[active] = fn(tabs[active]);
  commit(next, active, action);
}

/** Scroll position per history entry (keyed by the route object itself). */
const scrollPositions = new WeakMap<Route, number>();
export const saveScroll = (route: Route, top: number) => scrollPositions.set(route, top);
export const savedScroll = (route: Route) => scrollPositions.get(route);

export const currentRoute = (s: RouterState = routerStore.get()) => s.stack[s.index];

const sameRoute = (a: Route, b: Route) => JSON.stringify(a) === JSON.stringify(b);

export function navigate(route: Route, opts: { replace?: boolean; newTab?: boolean } = {}): void {
  if (opts.newTab) return openTab(route);
  const { stack, index } = routerStore.get();
  if (sameRoute(stack[index], route)) return;
  if (opts.replace) {
    updateActive((t) => {
      const s = [...t.stack];
      s[t.index] = route;
      return { ...t, stack: s };
    }, "replace");
    return;
  }
  updateActive((t) => {
    const s = [...t.stack.slice(0, t.index + 1), route].slice(-50);
    return { ...t, stack: s, index: s.length - 1 };
  }, "push");
}

export function back(): void {
  const { index } = routerStore.get();
  if (index > 0) updateActive((t) => ({ ...t, index: t.index - 1 }), "back");
}

export function forward(): void {
  const { stack, index } = routerStore.get();
  if (index < stack.length - 1) updateActive((t) => ({ ...t, index: t.index + 1 }), "forward");
}

// --- Tabs ---------------------------------------------------------------------------

export function openTab(route: Route = { name: "home" }, opts: { background?: boolean } = {}): void {
  const { tabs, active } = routerStore.get();
  const next = [...tabs, makeTab(route)];
  commit(next, opts.background ? active : next.length - 1, "tab");
}

export function closeTab(i: number): void {
  const { tabs, active } = routerStore.get();
  if (tabs.length <= 1) return;
  const next = tabs.filter((_, j) => j !== i);
  const nextActive = i < active ? active - 1 : i === active ? Math.min(i, next.length - 1) : active;
  commit(next, nextActive, "tab");
}

export function switchTab(i: number): void {
  const { tabs, active } = routerStore.get();
  if (i === active || i < 0 || i >= tabs.length) return;
  commit(tabs, i, "tab");
}

/** Drag-reorder: move the tab at `from` to position `to`; the active tab stays active. */
export function moveTab(from: number, to: number): void {
  const { tabs, active } = routerStore.get();
  if (from === to || from < 0 || to < 0 || from >= tabs.length || to >= tabs.length) return;
  const activeId = tabs[active].id;
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  commit(next, next.findIndex((t) => t.id === activeId), "tab");
}

export function cycleTab(dir: 1 | -1): void {
  const { tabs, active } = routerStore.get();
  switchTab((active + dir + tabs.length) % tabs.length);
}

/** Click handler helper: middle-click or Ctrl/Cmd-click opens in a new tab. */
export function wantsNewTab(e: { button?: number; ctrlKey?: boolean; metaKey?: boolean }): boolean {
  return e.button === 1 || !!e.ctrlKey || !!e.metaKey;
}

// --- Page titles (for tab labels) --------------------------------------------------------

const titleKey = (r: Route) => ("id" in r ? `${r.name}:${r.id}` : r.name);
export const titleStore = createStore({ titles: loadSetting<Record<string, string>>("tabTitles", {}) });

/** Pages report their name once loaded so tab labels can show it. */
export function setRouteTitle(route: Route, title: string | undefined): void {
  if (!title) return;
  const key = titleKey(route);
  const { titles } = titleStore.get();
  if (titles[key] === title) return;
  const next = { ...titles, [key]: title };
  // Keep the saved map small.
  const keys = Object.keys(next);
  if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete next[k];
  titleStore.set({ titles: next });
  saveSetting("tabTitles", next);
}

const FIXED: Partial<Record<Route["name"], string>> = {
  home: "Home",
  songs: "Songs",
  albums: "Albums",
  artists: "Artists",
  playlists: "Playlists",
  settings: "Settings",
  new: "New",
  local: "Local Files",
  listen: "Listen List",
  stats: "Stats",
  friends: "Friends",
};

export function routeLabel(r: Route, titles: Record<string, string> = titleStore.get().titles): string {
  if (FIXED[r.name]) return FIXED[r.name]!;
  if (r.name === "search") return `“${r.term}”`;
  if (r.name === "artistView") return r.title;
  return titles[titleKey(r)] ?? (r.name === "playlist" ? "Playlist" : r.name === "album" ? "Album" : r.name === "friend" ? "Profile" : "Artist");
}

/** Route for an Apple Music resource, or null if it isn't a page (e.g. a song). */
export function routeFor(r: Resource): Route | null {
  const t = r.type;
  if (t === "playlists" || t === "library-playlists") return { name: "playlist", id: r.id };
  if (t === "albums" || t === "library-albums") return { name: "album", id: r.id };
  if (t === "artists" || t === "library-artists") return { name: "artist", id: r.id };
  return null;
}
