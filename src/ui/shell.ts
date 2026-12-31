/**
 * Page-level plumbing: hiding Apple's UI underneath ours, and theming.
 */
import { loadSetting, saveSetting } from "./state/store";

const HIDE_STYLE_ID = "orchard-hide-apple";
let host: HTMLElement | null = null;

export const ACCENTS = ["#ff375f", "#fa7c3a", "#ffd60a", "#30d158", "#40c8e0", "#0a84ff", "#bf5af2"];

export function setHost(el: HTMLElement): void {
  host = el;
  applyAccent(loadSetting("accent", ACCENTS[0]));
}

/** Apple's page stays loaded (it owns MusicKit) but is hidden under our UI. */
export function setAppleUiVisible(visible: boolean): void {
  saveSetting("showAppleUi", visible);
  let style = document.getElementById(HIDE_STYLE_ID);
  if (!visible) {
    if (!style) {
      style = document.createElement("style");
      style.id = HIDE_STYLE_ID;
      // Not laid out at all, so Apple's page doesn't load and draw its pictures
      // either. (The player frames are iframes in the same body: those stay.)
      style.textContent = "body{visibility:hidden!important;overflow:hidden!important}body>:not(iframe){display:none!important}";
      (document.head ?? document.documentElement).appendChild(style);
    }
  } else {
    style?.remove();
  }
  if (host) host.style.display = visible ? "none" : "block";
}

export function isAppleUiVisible(): boolean {
  return !document.getElementById(HIDE_STYLE_ID);
}

export function applyAccent(color: string): void {
  host?.style.setProperty("--accent", color);
}
