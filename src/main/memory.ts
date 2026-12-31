/** Memory use for Settings → About (pure, unit-tested): Electron's numbers per process, summed into three parts. */

export type MemoryUse = { total: number; app: number; page: number; graphics: number };
type Metric = { type: string; memory: { privateBytes?: number; workingSetSize: number } };

/** In MB. `page`: Apple's page with Orchard's interface and players; `app`: the rest (window, network, sound, DRM). */
export function memoryUse(metrics: Metric[]): MemoryUse {
  const kb = { app: 0, page: 0, graphics: 0 };
  for (const m of metrics) {
    // Private: shared libraries would be counted once per process.
    kb[m.type === "Tab" ? "page" : m.type === "GPU" ? "graphics" : "app"] += m.memory.privateBytes ?? m.memory.workingSetSize;
  }
  const mb = (n: number) => Math.round(n / 1024);
  return { total: mb(kb.app + kb.page + kb.graphics), app: mb(kb.app), page: mb(kb.page), graphics: mb(kb.graphics) };
}
