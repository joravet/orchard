/** Which backup files to keep (pure, unit-tested). Names: orchard-YYYY-MM-DD.json */

const NAME = /^orchard-(\d{4}-\d{2})-\d{2}\.json$/;

export const backupName = (d: Date): string =>
  `orchard-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.json`;

/** Our backup files, newest first. */
export const backupFiles = (names: string[]): string[] => names.filter((n) => NAME.test(n)).sort().reverse();

/** Everything older than the last 14 days of use, except the first backup of each month. Files that aren't ours are never listed. */
export function toDelete(names: string[], keepDays = 14): string[] {
  const files = backupFiles(names);
  const firstOfMonth = new Map<string, string>();
  for (const n of files) firstOfMonth.set(NAME.exec(n)![1], n); // newest first, so the last one set is the month's first
  const monthly = new Set(firstOfMonth.values());
  return files.slice(keepDays).filter((n) => !monthly.has(n));
}
