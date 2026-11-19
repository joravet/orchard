/** Parsing an artist list pasted or exported from a spreadsheet (pure, tested). */

/** Splits one CSV line, handling quotes ("a, b" stays one field). */
export function csvLine(line: string, sep = ","): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export type ParsedRow = { name: string; note?: string; done?: boolean };

/**
 * Artist names from CSV/TSV/plain text. Uses an "Artist" column when there's a
 * header, otherwise the first column. A "Note(s)" column and a "Listened" /
 * "Done" / "Status" column are picked up too.
 */
export function parseArtistList(text: string): ParsedRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes("\t") ? "\t" : lines[0].includes(",") || lines[0].includes('"') ? "," : lines[0].includes(";") ? ";" : "\t";
  const rows = lines.map((l) => csvLine(l, sep));
  const header = rows[0].map((h) => h.toLowerCase());
  const artistCol = header.findIndex((h) => /^(artist|artists|name|band)\b/.test(h));
  const hasHeader = artistCol >= 0;
  const col = hasHeader ? artistCol : 0;
  const noteCol = hasHeader ? header.findIndex((h) => /^(note|notes|comment|comments|why|genre)\b/.test(h)) : -1;
  const doneCol = hasHeader ? header.findIndex((h) => /^(listened|done|status|heard|checked)\b/.test(h)) : -1;
  const seen = new Set<string>();
  const out: ParsedRow[] = [];
  for (const r of hasHeader ? rows.slice(1) : rows) {
    const name = (r[col] ?? "").replace(/^[-*•\d.)\s]+(?=\S)/, (m) => (/\d/.test(m) && !/[.)]/.test(m) ? m : "")).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const doneRaw = doneCol >= 0 ? (r[doneCol] ?? "").toLowerCase() : "";
    out.push({
      name,
      note: noteCol >= 0 && r[noteCol] ? r[noteCol] : undefined,
      done: doneCol >= 0 ? /^(y|yes|x|✓|✔|true|1|done|listened|heard)$/.test(doneRaw) : undefined,
    });
  }
  return out;
}

export function toCsv(rows: { name: string; status: string; note?: string; addedAt: number }[]): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return ["Artist,Status,Note,Added", ...rows.map((r) => [r.name, r.status, r.note ?? "", new Date(r.addedAt).toISOString().slice(0, 10)].map(esc).join(","))].join("\n");
}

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
