/**
 * Lyrics parsers (pure, unit-tested):
 *   - Apple Music TTML: word-by-word ("syllable-lyrics") or line-by-line.
 *   - LRC (LRCLIB): line-synced, plus "enhanced" <mm:ss.xx> word timing.
 */

export type LyricWord = { start: number; end: number; text: string; bg?: boolean };
export type LyricLine = {
  start: number;
  end: number;
  text: string;
  words?: LyricWord[];
  /** The line in Latin letters, and in your language (where Apple has them). */
  roman?: string;
  translation?: string;
};
export type Lyrics = {
  lines: LyricLine[];
  /** "word" = each word timed, "line" = each line timed, "none" = plain text. */
  sync: "word" | "line" | "none";
  source: string;
  /** Songwriter credits ("Written by"), shown after the last line. */
  writers?: string[];
};

/** "1:23.456", "83.456", "83.456s", "00:01:23.456", "1:02:03.4" -> seconds */
export function parseTime(v: string | undefined | null): number {
  if (!v) return NaN;
  const s = v.trim().replace(/s$/, "");
  if (!s.includes(":")) return parseFloat(s);
  return s.split(":").reduce((acc, part) => acc * 60 + parseFloat(part), 0);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i"));
  return m?.[1];
}

const sameText = (a: string, b: string) => {
  const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return bare(a) === bare(b);
};

/**
 * Apple's extra versions of each line: <translation> or <transliteration>
 * blocks holding <text for="L1">, where L1 is the line's itunes:key.
 */
export function parseExtraLines(ttml: string, kind: "translation" | "transliteration"): Map<string, string> {
  const out = new Map<string, string>();
  const block = ttml.match(new RegExp(`<${kind}\\b[^>]*[^/]>([\\s\\S]*?)</${kind}>`, "i"));
  for (const m of (block?.[1] ?? "").matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const key = attr(m[1], "for");
    const text = decode(m[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (key && text) out.set(key, text);
  }
  return out;
}

/** Parses Apple Music TTML into lines (with words when timed per word). */
export function parseTTML(ttml: string, source = "Apple Music"): Lyrics | null {
  const lines: LyricLine[] = [];
  const roman = parseExtraLines(ttml, "transliteration");
  const translated = parseExtraLines(ttml, "translation");
  let anyWordTiming = false;
  let anyLineTiming = false;
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pRe.exec(ttml))) {
    const pStart = parseTime(attr(pm[1], "begin"));
    const pEnd = parseTime(attr(pm[1], "end"));
    const inner = pm[2];
    const words: LyricWord[] = [];
    // Walk tags/text in order, tracking the open <span>s.
    const stack: { begin?: number; end?: number; bg: boolean }[] = [];
    const tokRe = /<(\/?)span\b([^>]*)>|<br\s*\/?>|([^<]+)/gi;
    let tm: RegExpExecArray | null;
    let lineText = "";
    while ((tm = tokRe.exec(inner))) {
      if (tm[3] !== undefined) {
        const text = decode(tm[3]);
        lineText += text;
        const top = stack[stack.length - 1];
        const bg = stack.some((s) => s.bg);
        if (top && Number.isFinite(top.begin) && text.trim()) {
          words.push({ start: top.begin!, end: Number.isFinite(top.end) ? top.end! : top.begin!, text, bg: bg || undefined });
        } else if (words.length) {
          words[words.length - 1].text += text; // spaces between word spans
        }
      } else if (tm[0].startsWith("<br")) {
        lineText += " ";
      } else if (tm[1] === "/") {
        stack.pop();
      } else {
        const a = tm[2] ?? "";
        const begin = parseTime(attr(a, "begin"));
        const end = parseTime(attr(a, "end"));
        const bg = /role\s*=\s*"x-bg"/i.test(a);
        stack.push({ begin: Number.isFinite(begin) ? begin : undefined, end: Number.isFinite(end) ? end : undefined, bg });
        // Spaces often sit outside the closing tag: give them to the previous word.
      }
    }
    const text = lineText.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const hasWords = words.length > 0;
    if (hasWords) anyWordTiming = true;
    const start = Number.isFinite(pStart) ? pStart : hasWords ? words[0].start : NaN;
    const end = Number.isFinite(pEnd) ? pEnd : hasWords ? words[words.length - 1].end : NaN;
    if (Number.isFinite(start)) anyLineTiming = true;
    const line: LyricLine = { start, end, text, words: hasWords ? words : undefined };
    const key = attr(pm[1], "itunes:key");
    // (Lines already in English come back unchanged: no need to show them twice.)
    const r = key && roman.get(key);
    const t = key && translated.get(key);
    if (r && !sameText(r, text)) line.roman = r;
    if (t && !sameText(t, text)) line.translation = t;
    lines.push(line);
  }
  if (!lines.length) return null;
  const sync = anyWordTiming ? "word" : anyLineTiming ? "line" : "none";
  if (sync !== "none") fillEnds(lines);
  const writers = parseSongwriters(ttml);
  return { lines, sync, source, ...(writers.length ? { writers } : {}) };
}

/** Apple's TTML lists credits as <songwriters><songwriter>Name</songwriter>…; unique, in order. */
export function parseSongwriters(ttml: string): string[] {
  const out: string[] = [];
  for (const m of ttml.matchAll(/<songwriter\b[^>]*>([\s\S]*?)<\/songwriter>/gi)) {
    const name = decode(m[1].replace(/<[^>]+>/g, "")).trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** A catalog "composerName" ("A, B & C") as a list. */
export function splitComposers(composer: string | undefined): string[] {
  if (!composer || composer.length > 5000) return [];
  return [...new Set(composer.split(/\s*(?:,|&|\/|;)\s*/).map((s) => s.trim()).filter(Boolean))];
}

// Anyone can send lyrics to LRCLIB: one made to be huge must not freeze Orchard.
const MAX_LYRICS = 500_000;
const MAX_LINE = 5000;

/** Parses LRC (optionally "enhanced" with <mm:ss.xx> word stamps). */
export function parseLRC(lrc: string, source = "LRCLIB"): Lyrics | null {
  if (lrc.length > MAX_LYRICS) return null;
  const lines: LyricLine[] = [];
  let anyWords = false;
  for (const raw of lrc.split(/\r?\n/)) {
    if (raw.length > MAX_LINE) continue;
    const stamps = [...raw.matchAll(/\[(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, "");
    // Enhanced LRC: "<00:12.34>word <00:12.80>word"
    const wordStamps = [...body.matchAll(/<(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)>([^<]*)/g)];
    const text = body.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    for (const s of stamps) {
      const start = parseTime(s[1].replace(/:(\d+)$/, ".$1").replace(/(\d+):(\d+)\.(\d+)/, "$1:$2.$3"));
      let words: LyricWord[] | undefined;
      if (wordStamps.length) {
        anyWords = true;
        words = wordStamps
          .map((w, i) => ({
            start: parseTime(w[1]),
            end: i + 1 < wordStamps.length ? parseTime(wordStamps[i + 1][1]) : NaN,
            text: w[2],
          }))
          .filter((w) => w.text.trim());
      }
      lines.push({ start, end: NaN, text, words });
    }
  }
  if (!lines.length) return null;
  lines.sort((a, b) => a.start - b.start);
  // Drop empty "spacer" lines but keep their start as the previous line's end.
  const out: LyricLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.text) {
      if (out.length && !Number.isFinite(out[out.length - 1].end)) out[out.length - 1].end = l.start;
      continue;
    }
    out.push(l);
  }
  fillEnds(out);
  return { lines: out, sync: anyWords ? "word" : "line", source };
}

export function plainLyrics(text: string, source: string): Lyrics | null {
  if (text.length > MAX_LYRICS) return null;
  const lines = text
    .split(/\r?\n/)
    .map((t) => t.trim())
    .map((t) => ({ start: NaN, end: NaN, text: t }));
  return lines.some((l) => l.text) ? { lines, sync: "none", source } : null;
}

/** Fill missing line/word end times from what follows. */
function fillEnds(lines: LyricLine[]): void {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const nextStart = lines[i + 1]?.start;
    if (!Number.isFinite(l.end)) {
      const lastWordEnd = l.words?.length ? l.words[l.words.length - 1].end : NaN;
      l.end = Number.isFinite(lastWordEnd) ? lastWordEnd : Number.isFinite(nextStart) ? Math.min(nextStart, l.start + 8) : l.start + 5;
    }
    if (l.words) {
      for (let j = 0; j < l.words.length; j++) {
        const w = l.words[j];
        if (!Number.isFinite(w.end) || w.end <= w.start) w.end = l.words[j + 1]?.start ?? l.end;
      }
    }
  }
}

/** Index of the line being sung at time t (-1 before the first line). */
export function activeLineIndex(lines: LyricLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
