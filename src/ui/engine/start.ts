/** Puts the two-player engine together: two song players, the mixer and the conductor. */
import { mk } from "../musickit/bridge";
import { audioStore, fadeStatusStore } from "../state/audio";
import { loadSetting } from "../state/store";
import { createConductor } from "./conductor";
import { safeText } from "./levels";
import { anySongPlayer, createFilePlayer } from "./filePlayer";
import { createMixer } from "./mixer";
import { createSongPlayer } from "./songPlayer";
import type { MixSettings, PlaybackEngine, SlotId, SongPlayer } from "./types";

/** Resolves with null when it can't start (no Web Audio, frames blocked...): the page's MusicKit plays then. */
export async function startEngine(opts: { holdAtEnd: () => boolean; /** Web Audio gets no sound from local files here. */ onSilentFiles: () => void }): Promise<PlaybackEngine | null> {
  // Way back to the old player for comparing: localStorage "orchard.engine.twoPlayers" = false.
  if (!mk().isAuthorized || !loadSetting("engine.twoPlayers", true)) return null;
  const mixer = createMixer();
  if (!mixer) return null;
  // The dev mock supplies stand-in players.
  const make = (window as unknown as { __orchardMockSongPlayer?: typeof createSongPlayer }).__orchardMockSongPlayer ?? createSongPlayer;
  try {
    const started = await Promise.race([
      Promise.all([make("a"), make("b")]),
      new Promise<never>((_, no) => setTimeout(() => no(new Error("the players took too long to start")), 25_000)),
    ]);
    const players: Record<SlotId, SongPlayer> = {
      a: anySongPlayer(started[0], createFilePlayer("a", opts.onSilentFiles)),
      b: anySongPlayer(started[1], createFilePlayer("b", opts.onSilentFiles)),
    };
    const settings = (): MixSettings => {
      const s = audioStore.get().settings;
      const fades = s.overlap && s.fadeContexts.includes(fadeStatusStore.get().context);
      return {
        crossfade: fades ? s.fade : 0,
        trimSilence: s.trimSilence,
        smoothSkip: s.smoothSkip,
        holdAtEnd: opts.holdAtEnd(),
        speed: s.speedControl ? s.speed : 1,
      };
    };
    const engine = createConductor({ players, mixer, settings, log: (...a) => console.info("[orchard] engine:", ...a.map((x) => (typeof x === "string" ? x : safeText(x)))) });
    (window as unknown as { __orchardEngine?: unknown }).__orchardEngine = engine;
    console.info("[orchard] engine: two players ready");
    return engine;
  } catch (err) {
    document.querySelectorAll("iframe[data-orchard-player]").forEach((f) => f.remove()); // the one that did start
    console.warn("[orchard] engine: couldn't start, using the page's player:", err instanceof Error ? err.message : err);
    return null;
  }
}
