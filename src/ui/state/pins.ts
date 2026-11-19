/** Pinned items (shown at the top of the sidebar). Stored locally. */
import type { Resource } from "../musickit/types";
import { slimTrack } from "../lib/cache";
import { createStore, loadSetting, saveSetting } from "./store";

export const pinStore = createStore({ pins: loadSetting<Resource[]>("pins", []) });

const save = (pins: Resource[]) => {
  pinStore.set({ pins });
  saveSetting("pins", pins);
};

export const isPinned = (r: Resource) => pinStore.get().pins.some((p) => p.id === r.id);

export function togglePin(r: Resource): boolean {
  const pins = pinStore.get().pins;
  if (pins.some((p) => p.id === r.id)) {
    save(pins.filter((p) => p.id !== r.id));
    return false;
  }
  save([...pins, slimTrack(r)]);
  return true;
}
