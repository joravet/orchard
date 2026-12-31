/**
 * Entry point of the injected UI. Runs inside music.apple.com (main world).
 * Renders into a shadow root so Apple's CSS and ours never collide.
 */
import { createRoot } from "react-dom/client";
import baseCss from "./styles.css?inline";
import themeCss from "./theme.css?inline";
import interLatin from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline";
import interLatinExt from "@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?inline";
import { App } from "./App";
import { waitForMusicKit } from "./musickit/bridge";
import { initPlayer, next, previous, togglePlay } from "./state/player";
import { installOutputRouting } from "./state/output";
import { initAudio } from "./state/audio";
import { startBackups } from "./state/backup";
import { installTooltipLayer } from "./lib/marquee";
import { back, closeTab, cycleTab, forward, openTab, routerStore } from "./state/router";
import { loadSetting } from "./state/store";
import { isAppleUiVisible, setAppleUiVisible, setHost } from "./shell";
import { focusSearchEvent } from "./components/TopBar";
import { FIND_EVENT } from "./views/CollectionView";

declare global {
  interface Window {
    __orchardInjected?: boolean;
  }
}

const css = `${baseCss}\n${themeCss}`;

/**
 * Fonts must be declared in the page itself (a shadow root can't load them),
 * and are embedded so they work offline and inside Apple's page.
 */
function installFonts(): void {
  if (document.getElementById("orchard-fonts")) return;
  const style = document.createElement("style");
  style.id = "orchard-fonts";
  const face = (src: string, range: string) =>
    `@font-face{font-family:"Inter Orchard";font-style:normal;font-display:swap;font-weight:100 900;src:url(${src}) format("woff2-variations");unicode-range:${range};}`;
  style.textContent =
    face(interLatin, "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD") +
    face(interLatinExt, "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF");
  document.head.appendChild(style);
}

function mount(): void {
  if (window.__orchardInjected) return;
  window.__orchardInjected = true;
  installFonts();

  const host = document.createElement("div");
  host.id = "orchard-host";
  // Attach to <html>, not <body>: Apple's app may re-render <body> contents.
  document.documentElement.appendChild(host);
  host.style.cssText = "position:fixed;inset:0;z-index:2147483646;display:block;";
  setHost(host);

  const shadow = host.attachShadow({ mode: "open" });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement("style");
    style.textContent = css;
    shadow.appendChild(style);
  }
  const container = document.createElement("div");
  container.className = "root";
  shadow.appendChild(container);
  const overlay = document.createElement("div");
  overlay.className = "root-overlay";
  shadow.appendChild(overlay);
  installTooltipLayer(overlay);

  setAppleUiVisible(loadSetting("showAppleUi", false));
  installShortcuts();
  isolateTyping(host);

  const root = createRoot(container);
  root.render(<App />);

  void startBackups();
  // main.ts opens Apple's light search page. If MusicKit isn't there (Apple moved
  // or changed that page), use the home page, as a browser would.
  const onLightPage = /\/search\/?$/.test(location.pathname);
  waitForMusicKit(onLightPage ? 45_000 : undefined)
    .then((m) => {
      initPlayer(m);
      installOutputRouting();
      initAudio();
    })
    .catch((err: unknown) => {
      console.error("[orchard]", err);
      if (onLightPage) return location.replace("/");
      root.render(<App bootError={err instanceof Error ? err.message : String(err)} />);
    });
}

/** Inserts text at the caret and notifies React (as if typed). */
function insertText(input: HTMLInputElement, text: string): void {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.setRangeText(text, start, end, "end");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
}

/**
 * Key events from Orchard's text boxes must never reach Apple's page: its
 * shortcut handlers (Space = play/pause, etc.) would hijack typing. They see
 * the event coming from our host element, not an <input>.
 */
function isolateTyping(host: HTMLElement): void {
  for (const type of ["keydown", "keypress", "keyup"] as const) {
    host.addEventListener(type, (e) => {
      if (isAppleUiVisible()) return;
      const t = e.composedPath()[0] as HTMLElement | undefined;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) e.stopPropagation();
    });
  }
}

/** Keyboard shortcuts. Capture phase so Apple's page handlers don't also fire. */
function installShortcuts(): void {
  window.addEventListener(
    "keydown",
    (e) => {
      const target = e.composedPath()[0] as HTMLElement | undefined;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      let handled = true;

      if (ctrl && e.shiftKey && key === "a") setAppleUiVisible(!isAppleUiVisible());
      else if (isAppleUiVisible()) handled = false; // let Apple's page have its keys
      else if (ctrl && key === "f") {
        // On a playlist/album page, Ctrl+F searches inside it; elsewhere it's global search.
        const find = new Event(FIND_EVENT, { cancelable: true });
        if (window.dispatchEvent(find)) window.dispatchEvent(new Event(focusSearchEvent));
      } else if (ctrl && key === "l") window.dispatchEvent(new Event(focusSearchEvent));
      else if (ctrl && key === "t") openTab();
      else if (ctrl && key === "w") closeTab(routerStore.get().active);
      else if (ctrl && e.key === "Tab") cycleTab(e.shiftKey ? -1 : 1);
      else if (e.altKey && e.key === "ArrowLeft") back();
      else if (e.altKey && e.key === "ArrowRight") forward();
      else if (typing && e.key === " " && !ctrl && !e.altKey && target instanceof HTMLInputElement) {
        // Apple's page uses Space for play/pause and swallows it, so type it ourselves.
        insertText(target, " ");
      } else if (typing) handled = false;
      else if (e.key === " ") void togglePlay();
      else if (ctrl && e.key === "ArrowRight") void next();
      else if (ctrl && e.key === "ArrowLeft") void previous();
      else handled = false;

      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true
  );
  // Mouse side buttons -> back / forward.
  window.addEventListener(
    "mouseup",
    (e) => {
      if (isAppleUiVisible() || (e.button !== 3 && e.button !== 4)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.button === 3) back();
      else forward();
    },
    true
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mount, { once: true });
} else {
  mount();
}
