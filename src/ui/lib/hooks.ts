import { createContext, useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** The main scrolling element - TrackList virtualizes against it. */
export const ScrollContext = createContext<RefObject<HTMLDivElement | null>>({ current: null });

type AsyncState<T> = { data: T | undefined; error: unknown; loading: boolean };

/** Runs an async loader when `deps` change; ignores stale results. */
export function useAsync<T>(loader: () => Promise<T>, deps: unknown[]): AsyncState<T> & { reload: () => void } {
  const [state, setState] = useState<AsyncState<T>>({ data: undefined, error: undefined, loading: true });
  const [nonce, setNonce] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    let alive = true;
    setState((s) => ({ data: s.data, error: undefined, loading: true }));
    loaderRef
      .current()
      .then((data) => alive && setState({ data, error: undefined, loading: false }))
      .catch((error: unknown) => {
        console.error("[orchard] load failed", error);
        if (alive) setState({ data: undefined, error, loading: false });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

/** Infinite list loaded 100 at a time (library songs/albums/artists). */
export function usePaged<T>(load: (offset: number) => Promise<{ items: T[]; hasMore: boolean; total?: number }>) {
  const [items, setItems] = useState<T[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [total, setTotal] = useState<number | undefined>();
  const [error, setError] = useState<unknown>();
  const busy = useRef(false);
  const offset = useRef(0);

  const loadMore = useCallback(async () => {
    if (busy.current || !hasMore) return;
    busy.current = true;
    try {
      const page = await load(offset.current);
      offset.current += page.items.length;
      setItems((prev) => [...prev, ...page.items]);
      setHasMore(page.hasMore && page.items.length > 0);
      if (page.total != null) setTotal(page.total);
    } catch (err) {
      setError(err);
      setHasMore(false);
    } finally {
      busy.current = false;
    }
  }, [hasMore, load]);

  useEffect(() => {
    void loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { items, hasMore, total, error, loadMore };
}
