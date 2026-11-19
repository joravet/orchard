/**
 * Renderer side of the desktop features: tray controls, Discord Rich
 * Presence, "now playing" notifications.
 */
import { artworkUrl } from "../lib/queue";
import { shareUrl } from "../musickit/edit";
import { native } from "../native";
import { next, nowPlayingResource, playbackPrefsStore, playerStore, previous, timeStore, togglePlay } from "./player";
import { createStore, loadSetting, saveSetting } from "./store";

export type DiscordSettings = { enabled: boolean; clientId: string; showButton: boolean };
export const discordStore = createStore<DiscordSettings>({ enabled: false, clientId: "", showButton: true, ...loadSetting<Partial<DiscordSettings>>("discord", {}) });
export function setDiscord(patch: Partial<DiscordSettings>): void {
  discordStore.set(patch);
  saveSetting("discord", discordStore.get());
  pushDiscord(true);
}

let lastKey = "";
function pushDiscord(force = false): void {
  if (!native.discord) return;
  const d = discordStore.get();
  const { nowPlaying, isPlaying } = playerStore.get();
  if (!d.enabled || !/^\d{15,22}$/.test(d.clientId.trim())) {
    if (lastKey !== "off") native.discord(null, null);
    lastKey = "off";
    return;
  }
  const { time, duration } = timeStore.get();
  const key = `${nowPlaying?.id}|${isPlaying}`;
  if (!force && key === lastKey) return;
  lastKey = key;
  if (!nowPlaying || !isPlaying) {
    native.discord(d.clientId.trim(), null); // clears the status while paused
    return;
  }
  const start = Date.now() - time * 1000;
  const art = nowPlaying.artwork && /^https:/.test(nowPlaying.artwork) ? artworkUrl(nowPlaying.artwork, 512) : undefined;
  const track = nowPlayingResource();
  const link = track ? shareUrl(track) : undefined;
  const clip = (s: string) => (s.length > 120 ? s.slice(0, 117) + "…" : s.length < 2 ? `${s}  ` : s);
  native.discord(d.clientId.trim(), {
    type: 2, // "Listening to"
    details: clip(nowPlaying.title),
    state: clip(`by ${nowPlaying.artist || "Unknown artist"}`),
    timestamps: duration ? { start: Math.round(start), end: Math.round(start + duration * 1000) } : { start: Math.round(start) },
    assets: art ? { large_image: art, large_text: clip(nowPlaying.album || nowPlaying.title) } : undefined,
    buttons: d.showButton && link ? [{ label: "Listen on Apple Music", url: link }] : undefined,
  });
}

let lastNotified = "";
function notifySong(): void {
  const { nowPlaying, isPlaying } = playerStore.get();
  if (!playbackPrefsStore.get().notifications || !nowPlaying || !isPlaying || nowPlaying.id === lastNotified) return;
  lastNotified = nowPlaying.id;
  if (document.hasFocus()) return; // only when Orchard is in the background
  try {
    const icon = nowPlaying.artwork ? artworkUrl(nowPlaying.artwork, 128) : undefined;
    new Notification(nowPlaying.title, { body: [nowPlaying.artist, nowPlaying.album].filter(Boolean).join(" — "), icon, silent: true });
  } catch {
    /* notifications unavailable */
  }
}

let started = false;
export function startDesktop(): void {
  if (started) return;
  started = true;
  native.onCommand?.((cmd) => {
    if (cmd === "toggle") void togglePlay();
    else if (cmd === "next") void next();
    else if (cmd === "previous") void previous();
  });
  let lastTray = "";
  const sync = () => {
    const { nowPlaying, isPlaying } = playerStore.get();
    const key = `${nowPlaying?.id}|${isPlaying}`;
    if (key !== lastTray) {
      lastTray = key;
      native.nowPlaying?.({ title: nowPlaying?.title ?? "", artist: nowPlaying?.artist ?? "", playing: isPlaying });
    }
    pushDiscord();
    notifySong();
  };
  playerStore.subscribe(sync);
  // Seeks change the Discord timestamps.
  let lastTime = 0;
  timeStore.subscribe(() => {
    const t = timeStore.get().time;
    if (Math.abs(t - lastTime) > 3) pushDiscord(true);
    lastTime = t;
  });
  sync();
}
