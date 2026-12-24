/** Finding a song's first sound while it plays unheard, so a crossfade doesn't fade into silence. */
import { slotLoudnessNow } from "../state/audio";
import { introStart } from "./levels";
import type { SlotId } from "./types";

/** Look for a song's first sound for at most this long. */
const INTRO_SECONDS = 6;
const INTRO_LUFS = -50;

/** Where songs' sound starts, by id, once found (0 = right away). */
export const intros = new Map<string, number>();

/** Keep playing (unheard) until there's sound. Nothing within INTRO_SECONDS: start at the beginning after all. */
export async function findIntro(slot: SlotId, element: () => HTMLMediaElement | null, check: () => void): Promise<number> {
  const end = Date.now() + (INTRO_SECONDS + 1.5) * 1000;
  for (let el = element(); el && !el.paused && el.currentTime < INTRO_SECONDS && Date.now() < end; el = element()) {
    const loudness = slotLoudnessNow(slot);
    if (loudness !== null && loudness > INTRO_LUFS) return introStart(el.currentTime);
    await new Promise((r) => setTimeout(r, 50));
    check();
  }
  check(); // (stopped because something else is loading: that says nothing about this song)
  return 0;
}
