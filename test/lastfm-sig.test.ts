import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

// Same algorithm as src/main/lastfm.ts (which imports electron, so it can't load here).
function signature(params: Record<string, string>, secret: string): string {
  const base = Object.keys(params).filter((k) => k !== "format" && k !== "callback").sort().map((k) => k + params[k]).join("");
  return crypto.createHash("md5").update(base + secret, "utf8").digest("hex");
}

test("Last.fm signature: sorted name+value pairs + secret, md5", () => {
  const p = { method: "auth.getSession", api_key: "KEY", token: "TOK", format: "json" };
  const expected = crypto.createHash("md5").update("api_keyKEYmethodauth.getSessiontokenTOKSECRET").digest("hex");
  assert.equal(signature(p, "SECRET"), expected);
});
