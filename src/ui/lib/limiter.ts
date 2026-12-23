/**
 * Caps how many Apple Music API requests are in flight at once, app-wide.
 *
 * A big playlist loads 8 pages at a time; background work (the "which
 * playlists is this song in" index refreshing every playlist) used to add
 * up to 16 more on top. Apple answers bursts like that by refusing requests,
 * which left a playlist page showing a partly loaded list. Requests for what
 * you're looking at ("foreground") go first; background ones use at most
 * `maxBackground` slots and wait whenever foreground work is queued.
 */
export type Limiter = {
  run<T>(fn: () => Promise<T>, background?: boolean): Promise<T>;
  stats(): { inFlight: number; backgroundInFlight: number; waiting: number };
};

export function createLimiter(max = 8, maxBackground = 2): Limiter {
  let inFlight = 0;
  let bgInFlight = 0;
  const queue: { bg: boolean; start: () => void }[] = [];

  const canStart = (bg: boolean) => inFlight < max && (!bg || (bgInFlight < maxBackground && !queue.some((w) => !w.bg)));

  const pump = () => {
    for (let i = 0; i < queue.length; ) {
      const w = queue[i];
      // Foreground waiters always come before background ones.
      if (w.bg && queue.some((x) => !x.bg)) {
        i++;
        continue;
      }
      if (inFlight >= max) return;
      if (w.bg && bgInFlight >= maxBackground) {
        i++;
        continue;
      }
      queue.splice(i, 1);
      w.start();
    }
  };

  return {
    run<T>(fn: () => Promise<T>, background = false): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          inFlight++;
          if (background) bgInFlight++;
          fn()
            .then(resolve, reject)
            .finally(() => {
              inFlight--;
              if (background) bgInFlight--;
              pump();
            });
        };
        // Foreground: start if there's a free slot and no other foreground request is waiting.
        // Background: only within its share, and only when nothing is waiting at all.
        const go = background ? canStart(true) && queue.length === 0 : inFlight < max && !queue.some((w) => !w.bg);
        if (go) start();
        else queue.push({ bg: background, start });
      });
    },
    stats: () => ({ inFlight, backgroundInFlight: bgInFlight, waiting: queue.length }),
  };
}
