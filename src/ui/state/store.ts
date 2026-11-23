import { useRef, useSyncExternalStore } from "react";

/** Tiny observable store; React reads it via useSyncExternalStore. */
export type Store<T> = {
  get(): T;
  set(patch: Partial<T>): void;
  subscribe(listener: () => void): () => void;
};

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      let changed = false;
      for (const key of Object.keys(patch) as (keyof T)[]) {
        if (!Object.is(state[key], patch[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      state = { ...state, ...patch };
      listeners.forEach((l) => l());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Same values (one level deep)? Lets a selector return a fresh `{ a, b }` each time. */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/**
 * Re-renders only when the selected part changes. `useStore(playerStore)` in
 * App re-rendered the whole tree (11k-song pages included) on every skip,
 * queue sync and toast.
 */
export function useStoreSelector<T extends object, S>(store: Store<T>, select: (state: T) => S, isEqual: (a: S, b: S) => boolean = shallowEqual): S {
  // Cached per store state AND selector: a selector that reads props (e.g.
  // "is *this* playlist playing?") must be re-run when the props change, even
  // if the store didn't. isEqual keeps the returned value stable for React.
  const cache = useRef<{ state: T; select: (state: T) => S; value: S } | null>(null);
  const getSnapshot = () => {
    const state = store.get();
    const c = cache.current;
    if (c && c.state === state && c.select === select) return c.value;
    const next = select(state);
    const value = c && isEqual(c.value, next) ? c.value : next;
    cache.current = { state, select, value };
    return value;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

// --- persisted settings (localStorage on the music.apple.com origin) -------------

export function loadSetting<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`orchard.${key}`);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

const warnedKeys = new Set<string>();

export function saveSetting(key: string, value: unknown): void {
  try {
    localStorage.setItem(`orchard.${key}`, JSON.stringify(value));
  } catch (err) {
    // Usually "storage full": music.apple.com's ~5 MB is shared with Apple's own
    // data. A silent failure here is how "the queue didn't save" hid, so say it
    // (once per key, it can fire every few seconds).
    if (warnedKeys.has(key)) return;
    warnedKeys.add(key);
    let size = 0;
    try {
      size = JSON.stringify(value)?.length ?? 0;
    } catch {
      /* not serializable */
    }
    console.warn(`[orchard] couldn't save setting "${key}" (${Math.round(size / 1024)} KB): ${(err as Error)?.name ?? err}`, err);
  }
}
