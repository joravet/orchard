/** Scoring for Discover (pure, tested). */
import { artistKey } from "./artists.ts";

export type SimilarHit = {
  /** The artist of yours this came from. */
  seed: string;
  /** How much that seed matters (more songs = more weight). */
  weight: number;
  /** The suggested artist. */
  name: string;
  /** 0..1 how similar (Last.fm match, or Apple's rank). */
  strength: number;
};

export type Candidate = { key: string; name: string; score: number; because: string[] };

/**
 * Sum the evidence for each suggested artist. Being recommended by several of
 * your artists counts for more than one very strong link, so the ranking
 * favors artists that sit in the middle of your taste.
 */
export function scoreCandidates(hits: SimilarHit[], known: Set<string>): Candidate[] {
  const by = new Map<string, { name: string; score: number; seeds: Map<string, number> }>();
  for (const h of hits) {
    const key = artistKey(h.name);
    if (!key || known.has(key)) continue;
    const e = by.get(key) ?? { name: h.name, score: 0, seeds: new Map<string, number>() };
    const add = h.weight * Math.max(0, Math.min(1, h.strength));
    // Count each seed once (Apple + Last.fm for the same seed: take the stronger).
    const prev = e.seeds.get(h.seed) ?? 0;
    if (add > prev) {
      e.score += add - prev;
      e.seeds.set(h.seed, add);
    }
    by.set(key, e);
  }
  return [...by.entries()]
    .map(([key, e]) => {
      const breadth = 1 + 0.35 * (e.seeds.size - 1);
      const because = [...e.seeds.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
      return { key, name: e.name, score: e.score * breadth, because };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
