/**
 * Audio output device selection (speakers, headphones, ...).
 *
 * MusicKit creates its own <audio>/<video> elements (not always in the DOM),
 * so we hook HTMLMediaElement.play to route every element to the chosen
 * device via setSinkId, and re-route known elements when the choice changes.
 */
import { createStore, loadSetting, saveSetting } from "./store";

type SinkElement = HTMLMediaElement & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };

export const outputStore = createStore({
  deviceId: loadSetting<string>("audioOutput", "default"),
  devices: [] as { id: string; label: string }[],
});

const elements = new Set<SinkElement>();
let installed = false;

/** Called once for every media element MusicKit plays through (the audio engine hooks in here). */
export const mediaElementListeners = new Set<(el: HTMLMediaElement) => void>();
const announced = new WeakSet<HTMLMediaElement>();
function announce(el: HTMLMediaElement): void {
  if (announced.has(el)) return;
  announced.add(el);
  mediaElementListeners.forEach((l) => {
    try {
      l(el);
    } catch (err) {
      console.warn("[orchard] media element hook failed", err);
    }
  });
}
/** Every media element seen so far. */
export const knownMediaElements = (): HTMLMediaElement[] => [...elements];

const routing = new WeakMap<SinkElement, string>();
function route(el: SinkElement): void {
  const id = outputStore.get().deviceId;
  // "default" is "" to the browser; comparing against "default" made this
  // re-route on every play, and overlapping calls fail with AbortError.
  const sink = id === "default" ? "" : id;
  if (typeof el.setSinkId !== "function" || (el.sinkId ?? "") === sink || routing.get(el) === sink) return;
  routing.set(el, sink);
  el.setSinkId(sink)
    .catch((err: unknown) => {
      if ((err as { name?: string })?.name !== "AbortError") console.warn("[orchard] setSinkId failed", err);
    })
    .finally(() => routing.delete(el));
}

/**
 * Songs uploaded to your library play from a plain URL (not Apple's usual
 * stream). Load those as CORS requests (the main process adds the header),
 * otherwise Web Audio is handed silence for them. Each window (the page, and
 * the player frames) has its own media element prototype.
 */
export function hookMediaSrc(win: Window & typeof globalThis): void {
  const proto = win.HTMLMediaElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, "src");
  if (!desc?.set || !desc.get) return;
  Object.defineProperty(proto, "src", {
    configurable: true,
    enumerable: desc.enumerable,
    get(this: HTMLMediaElement) {
      return desc.get!.call(this);
    },
    set(this: HTMLMediaElement, v: string) {
      try {
        if (typeof v === "string" && /^https:/i.test(v) && this.crossOrigin == null && this.dataset.orchardDirect !== "1") {
          this.crossOrigin = "use-credentials";
          console.info("[orchard] direct audio URL (uploaded song?), loading with CORS:", new URL(v).hostname);
        }
      } catch {
        /* ignore */
      }
      desc.set!.call(this, v);
    },
  });
}

export function installOutputRouting(): void {
  if (installed) return;
  installed = true;
  const proto = HTMLMediaElement.prototype;
  const play = proto.play;
  proto.play = function (this: SinkElement, ...args: []) {
    elements.add(this);
    route(this);
    announce(this);
    return play.apply(this, args);
  };
  document.querySelectorAll("audio, video").forEach((el) => elements.add(el as SinkElement));
  hookMediaSrc(window);
  if (outputStore.get().deviceId !== "default") watchDevices(); // back to it when it's plugged in again
}

/** The media element MusicKit is currently playing through, if we can see it. */
export function activeMediaElement(): HTMLMediaElement | null {
  let best: HTMLMediaElement | null = null;
  const consider = (el: HTMLMediaElement) => {
    if (!el.src && !el.srcObject && !el.currentSrc) return;
    if (el.dataset.orchardDeck === "1") return; // the crossfade's second player, not what's "now playing"
    if (!best || (best.paused && !el.paused)) best = el;
  };
  elements.forEach(consider);
  if (!best) document.querySelectorAll("audio, video").forEach((el) => consider(el as HTMLMediaElement));
  return best;
}

let watching = false;
/**
 * Listing devices, or listening for changes, makes Chromium start its camera
 * process (60 MB) for good. So only once there's a use for it: a device list
 * on screen, or a chosen device. (The system default is followed without this.)
 */
function watchDevices(): void {
  if (watching) return;
  watching = true;
  navigator.mediaDevices?.addEventListener?.("devicechange", () => void refreshDevices());
}

export async function refreshDevices(): Promise<void> {
  watchDevices();
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    let n = 0;
    const devices = all
      .filter((d) => d.kind === "audiooutput" && d.deviceId !== "communications")
      .map((d) => ({
        id: d.deviceId,
        label: d.deviceId === "default" ? `System default${d.label ? ` (${d.label.replace(/^Default - /, "")})` : ""}` : d.label || `Speaker ${++n}`,
      }));
    if (!devices.some((d) => d.id === "default")) devices.unshift({ id: "default", label: "System default" });
    outputStore.set({ devices });
  } catch (err) {
    console.warn("[orchard] can't list audio devices", err);
    outputStore.set({ devices: [{ id: "default", label: "System default" }] });
  }
}

export function setOutputDevice(id: string): void {
  outputStore.set({ deviceId: id });
  saveSetting("audioOutput", id);
  elements.forEach(route);
}
