/** Random picks for the Listen List's "Feeling lucky" (pure, tested). */

/** Pick a uniformly random item, and which wheel slice it is (wheel shows at most `max`). */
export function pickForWheel<T>(items: T[], max: number, rand = Math.random): { shown: T[]; winner: T; index: number } | null {
  if (!items.length) return null;
  const winner = items[Math.floor(rand() * items.length)];
  let shown = items;
  if (items.length > max) {
    const others = items.filter((x) => x !== winner);
    for (let i = others.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [others[i], others[j]] = [others[j], others[i]];
    }
    shown = [...others.slice(0, max - 1), winner];
    for (let i = shown.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [shown[i], shown[j]] = [shown[j], shown[i]];
    }
  }
  return { shown, winner, index: shown.indexOf(winner) };
}

/**
 * Slot-machine reel: the winner is drawn uniformly from the WHOLE list first,
 * then a strip of random "passing by" names is built around it. The strip is
 * only decoration; it never affects who wins.
 *   strip[0..1]       what's showing before the spin (`keep` stays in the middle)
 *   strip[winnerAt]   the winner, landing in the middle row
 *   strip[winnerAt+1] one more below it so the window is full
 */
export function buildReel<T>(items: T[], length: number, keep?: T, rand = Math.random): { strip: T[]; winner: T; winnerAt: number } | null {
  if (!items.length) return null;
  const winner = items[Math.floor(rand() * items.length)];
  const pick = (avoid: T | undefined): T => {
    if (items.length === 1) return items[0];
    for (let tries = 0; tries < 8; tries++) {
      const x = items[Math.floor(rand() * items.length)];
      if (x !== avoid) return x;
    }
    return items.find((x) => x !== avoid) ?? items[0];
  };
  const strip: T[] = [];
  strip.push(pick(keep)); // row above
  strip.push(keep ?? pick(strip[0])); // middle row before the spin
  const n = Math.max(length, 6);
  while (strip.length < n - 2) strip.push(pick(strip[strip.length - 1]));
  // Don't show the winner right before itself.
  if (strip[strip.length - 1] === winner && items.length > 1) strip[strip.length - 1] = pick(winner);
  strip.push(winner);
  strip.push(pick(winner));
  return { strip, winner, winnerAt: strip.length - 2 };
}
