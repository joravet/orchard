/**
 * Silent safety copies of what only Orchard knows (Listen List, settings):
 * one JSON file a day in userData/backups. The page sends the data; it's
 * otherwise only in the browser storage of music.apple.com.
 */
import { app } from "electron";
import { handle } from "./ipc";
import fs from "node:fs";
import path from "node:path";
import { backupFiles, backupName, toDelete } from "./backupRules";

const DIR = () => path.join(app.getPath("userData"), "backups");
const MAX_CHARS = 10_000_000;

export function setupBackups(): void {
  handle("orchard:backup:save", async (_e, json: unknown) => {
    if (typeof json !== "string" || json.length > MAX_CHARS) return false;
    try {
      JSON.parse(json);
      await fs.promises.mkdir(DIR(), { recursive: true });
      const file = path.join(DIR(), backupName(new Date()));
      // Written beside it first: a crash halfway never damages an existing backup.
      await fs.promises.writeFile(`${file}.tmp`, json);
      await fs.promises.rename(`${file}.tmp`, file);
      for (const old of toDelete(await fs.promises.readdir(DIR()))) await fs.promises.unlink(path.join(DIR(), old)).catch(() => {});
      return true;
    } catch (err) {
      console.warn("[orchard] backup failed", err);
      return false;
    }
  });
  /** The backups, newest first, one at a time: 0 = the latest. Null when there's none. */
  handle("orchard:backup:read", async (_e, index: unknown) => {
    try {
      const name = backupFiles(await fs.promises.readdir(DIR()))[Number(index)];
      return name ? await fs.promises.readFile(path.join(DIR(), name), "utf8") : null;
    } catch {
      return null;
    }
  });
}
