/** In-app updates, as the page sees them (the main process does the work). */
import { native } from "../native";
import type { UpdateState } from "../../main/updateRules";
import { createStore } from "./store";

export const updateStore = createStore<UpdateState>({ phase: "unsupported", current: native.status().version });

const apply = (s: UpdateState) => updateStore.set({ version: undefined, notes: undefined, percent: undefined, error: undefined, ...s });
let heard = false;
native.update?.onState((s) => {
  heard = true;
  apply(s);
});
// Don't let the first answer overwrite anything newer that was pushed meanwhile.
void native.update?.get().then((s) => !heard && apply(s), () => {});

export const checkForUpdate = () => void native.update?.check().catch(() => {});
export const downloadUpdate = () => void native.update?.download().catch(() => {});
export const installUpdate = () => void native.update?.install().catch(() => {});

/** What the hint in the sidebar says, or null when there's nothing to tell. */
export function updateWaiting(u: UpdateState): string | null {
  if (!u.version) return null;
  if (u.phase === "downloading") return "Downloading update…";
  if (u.phase === "ready" || u.phase === "installing") return "Restart to update";
  return "Update available";
}
