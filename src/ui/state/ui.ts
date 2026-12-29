/** App-level UI state: panels, full-window player, mini player. */
import { native } from "../native";
import { createStore, loadSetting, saveSetting } from "./store";

export const uiStore = createStore({
  queueOpen: loadSetting("queueOpen", false),
  lyricsOpen: false,
  sidebarOpen: loadSetting("sidebarOpen", true),
  fullPlayer: false,
  mini: false,
  /** Width of the right-hand panel (lyrics / queue), drag its left edge to change. */
  panelWidth: loadSetting("panelWidth", 330),
  /** Extra lines under the lyrics, for songs that have them. */
  lyricsRoman: loadSetting("lyricsRoman", true),
  lyricsTranslation: loadSetting("lyricsTranslation", false),
  /** Settings open in their own window-like panel over the app (Cider-style). */
  settingsOpen: false,
});

export function openSettings(open = true): void {
  uiStore.set({ settingsOpen: open });
}

export function setPanelWidth(w: number): void {
  const width = Math.round(Math.min(640, Math.max(260, w)));
  uiStore.set({ panelWidth: width });
  saveSetting("panelWidth", width);
}

export function toggleQueue(open = !uiStore.get().queueOpen): void {
  uiStore.set({ queueOpen: open, ...(open ? { lyricsOpen: false } : {}) });
  saveSetting("queueOpen", open);
}

/** Lyrics share the right-hand panel with the queue. */
export function toggleLyrics(open = !uiStore.get().lyricsOpen): void {
  uiStore.set({ lyricsOpen: open, ...(open ? { queueOpen: false } : {}) });
  if (open) saveSetting("queueOpen", false);
}

export function toggleLyricsExtra(which: "lyricsRoman" | "lyricsTranslation"): void {
  const on = !uiStore.get()[which];
  uiStore.set({ [which]: on });
  saveSetting(which, on);
}

export function toggleSidebar(open = !uiStore.get().sidebarOpen): void {
  uiStore.set({ sidebarOpen: open });
  saveSetting("sidebarOpen", open);
}

/** Full-window Now Playing view (also makes the window full screen). */
export function setFullPlayer(on: boolean): void {
  uiStore.set({ fullPlayer: on });
  native.setFullScreen(on);
}

/** Compact always-on-top mini player. */
export function setMiniPlayer(on: boolean): void {
  if (on) uiStore.set({ fullPlayer: false });
  uiStore.set({ mini: on });
  native.setMiniPlayer(on);
}
