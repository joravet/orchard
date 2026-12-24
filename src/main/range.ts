/** HTTP Range requests for local files (pure, unit-tested). */

export type ByteRange = { start: number; end: number };

/** The part asked for (`end` included); null = the whole file; "invalid" = there's no such part. */
export function parseRange(header: string | null, size: number): ByteRange | null | "invalid" {
  const m = /^\s*bytes=(\d*)-(\d*)\s*$/i.exec(header ?? "");
  if (!m || (!m[1] && !m[2])) return null; // none, or a kind we don't do: the whole file is a valid answer
  if (!m[1]) {
    const last = Math.min(size, Number(m[2])); // "-500": the last 500 bytes
    return last > 0 ? { start: size - last, end: size - 1 } : "invalid";
  }
  const start = Number(m[1]);
  const end = m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  if (m[2] && Number(m[2]) < start) return null;
  return start < size ? { start, end } : "invalid";
}
