/** The plain logic behind in-app updates (no Electron here, so it can be tested). */

export type UpdatePhase = "unsupported" | "idle" | "checking" | "latest" | "available" | "downloading" | "ready" | "installing";

export type UpdateState = {
  phase: UpdatePhase;
  /** The version that's running. */
  current: string;
  /** The newer version, once one has been found. */
  version?: string;
  /** Its release notes as plain text. */
  notes?: string;
  /** Download progress, 0-100. */
  percent?: number;
  /** What went wrong last, in words for Settings. */
  error?: string;
};

/** Only look for updates when nothing is already under way. */
export const canCheck = (phase: UpdatePhase) => phase === "idle" || phase === "latest" || phase === "available";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * GitHub sends release notes as HTML. They are only ever shown as text, so the
 * tags are turned into line breaks and bullets, and the rest is dropped.
 */
export function notesToText(notes: unknown, max = 4000): string {
  const raw = Array.isArray(notes)
    ? notes.map((n) => (n as { note?: unknown } | null)?.note ?? "").join("\n\n")
    : typeof notes === "string"
      ? notes
      : "";
  const text = raw
    .slice(0, max * 5)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<li\b[^>]*>\s*/gi, "\n• ")
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|ul|ol|pre|blockquote|tr)\s*>/gi, "\n")
    .replace(/<\/?[a-z!][^>]*>/gi, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? all;
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** A calm, plain sentence for whatever the updater threw. */
export function updateErrorMessage(err: unknown, doing: "check" | "download" | "install"): string {
  const e = (err ?? {}) as { message?: unknown; code?: unknown; statusCode?: unknown };
  const message = String(e.message ?? err ?? "");
  const code = String(e.code ?? "");
  // The message can carry a whole feed or response; only its start says what happened.
  const head = `${code} ${message.slice(0, 600)}`;
  const status = Number(e.statusCode) || Number(/HttpError: (\d{3})/.exec(head)?.[1] ?? 0);
  if (/net::ERR_|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|socket hang up|timed out/i.test(head)) {
    return "Couldn't reach GitHub. Check your internet connection and try again.";
  }
  if (status === 403 || status === 429 || /rate limit/i.test(head)) return "GitHub is limiting requests right now. Try again later.";
  if (doing === "check" && (status === 404 || status === 406 || /No published versions|NO_PUBLISHED_VERSIONS|CHANNEL_FILE_NOT_FOUND|LATEST_VERSION_NOT_FOUND/.test(head))) {
    return "No update has been published yet.";
  }
  if (doing === "download") {
    if (/CHECKSUM_MISMATCH|checksum mismatch/i.test(head)) return "The download didn't match the release, so it was thrown away. Try again.";
    if (status === 404) return "The update file is missing from the release. Try again later.";
    return "The download failed. Try again.";
  }
  if (doing === "install") return "Couldn't start the installer. Quit Orchard and try again.";
  return "Couldn't check for updates. Try again later.";
}

const numbers = (v: string) => v.split(".").map(Number);

/** Is a downloaded installer (by its file name) one we're already past? */
export function isStaleInstaller(fileName: string, current: string): boolean {
  const found = /(\d+\.\d+\.\d+)\.exe$/i.exec(fileName)?.[1];
  if (!found || !/^\d+\.\d+\.\d+$/.test(current)) return false;
  const a = numbers(found);
  const b = numbers(current);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return true;
}
