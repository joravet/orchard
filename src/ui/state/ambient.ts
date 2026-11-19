/**
 * Ambient color: the app's background glows with colors from the artwork of
 * what's playing (Cider-style), and can be turned off in Settings.
 */
import { artworkUrl } from "../lib/queue";
import { hexToRgb, pickColors, rgbString, tame, type RGB } from "../lib/palette";
import { playerStore } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

export type AppearanceSettings = {
  ambient: boolean;
  /** 0..1 */
  intensity: number;
  /** "comfortable" | "compact" track rows */
  density: "comfortable" | "compact";
  /** Blurred artwork behind album/playlist headers */
  heroBlur: boolean;
};

const DEFAULTS: AppearanceSettings = { ambient: true, intensity: 0.6, density: "comfortable", heroBlur: true };

export const appearanceStore = createStore({
  settings: { ...DEFAULTS, ...loadSetting<Partial<AppearanceSettings>>("appearance", {}) } as AppearanceSettings,
  a: "70, 40, 60",
  b: "40, 50, 80",
});

export function setAppearance(patch: Partial<AppearanceSettings>): void {
  const settings = { ...appearanceStore.get().settings, ...patch };
  appearanceStore.set({ settings });
  saveSetting("appearance", settings);
}

const cache = new Map<string, [string, string]>();

function sample(url: string): Promise<[RGB, RGB] | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 24;
        const g = c.getContext("2d", { willReadFrequently: true })!;
        g.drawImage(img, 0, 0, 24, 24);
        resolve(pickColors(g.getImageData(0, 0, 24, 24).data));
      } catch {
        resolve(null); // image wasn't readable (no CORS)
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

let last = "";
async function update(): Promise<void> {
  const np = playerStore.get().nowPlaying;
  const key = np?.artwork ?? "";
  if (key === last) return;
  last = key;
  if (!np?.artwork) return;
  const hit = cache.get(key);
  if (hit) return appearanceStore.set({ a: hit[0], b: hit[1] });
  const url = artworkUrl(np.artwork, 64);
  const picked = url ? await sample(url) : null;
  let colors: [string, string] | null = null;
  if (picked) colors = [rgbString(picked[0]), rgbString(picked[1])];
  else {
    const bg = hexToRgb(np.bgColor);
    if (bg) {
      const t = tame(bg);
      colors = [rgbString(t), rgbString(tame([t[2], t[0], t[1]]))];
    }
  }
  if (!colors || last !== key) return;
  cache.set(key, colors);
  appearanceStore.set({ a: colors[0], b: colors[1] });
}

let started = false;
export function startAmbient(): void {
  if (started) return;
  started = true;
  playerStore.subscribe(() => void update());
  void update();
}
