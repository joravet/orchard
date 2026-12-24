/**
 * The two-player engine's mixer: one level and one normalization gain per
 * player, into Orchard's shared chain (correction, EQ, width, crossfeed,
 * limiter, volume, output device). The nodes live in state/audio.ts with the
 * rest of the graph; this is their face towards the Conductor.
 */
import { slotFade, slotLevel, slotLoudnessNow, slotSetLive, slotSetSong, startSlots } from "../state/audio";
import type { Mixer } from "./types";

/** Null when Orchard Audio is off or Web Audio isn't available. */
export function createMixer(): Mixer | null {
  if (!startSlots()) return null;
  return {
    fade: slotFade,
    level: slotLevel,
    setSong: slotSetSong,
    setLive: slotSetLive,
    loudnessNow: slotLoudnessNow,
  };
}
