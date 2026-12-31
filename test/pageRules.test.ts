import { test } from "node:test";
import assert from "node:assert/strict";
import { isAppleHost, isAutoAddFolder, isMusicPage, isNetworkPath, isSignInHost, mayCheck, mayRequest, pageCsp } from "../src/main/pageRules.ts";
import { splitNext } from "../src/ui/lib/queue.ts";
import { parseLRC, plainLyrics } from "../src/ui/lib/lyrics-parse.ts";

test("only music.apple.com itself is Orchard's page", () => {
  assert.equal(isMusicPage("https://music.apple.com/us/search"), true);
  for (const u of ["http://music.apple.com/", "https://music.apple.com.evil.com/", "https://evil.com/music.apple.com", "https://music.apple.com:8443/", "https://a@evil.com", "about:blank", "", undefined]) assert.equal(isMusicPage(u), false, u);
  assert.equal(isAppleHost("https://notapple.com"), false);
  assert.equal(isAppleHost("https://idmsa.apple.com/x"), true);
  assert.equal(isSignInHost("https://www.icloud.com/"), true);
  assert.equal(isSignInHost("https://eviicloud.com/"), false);
});

test("Apple's script and connection rules stay, the rest goes", () => {
  const csp = pageCsp(["default-src 'self'; style-src 'self'; script-src 'self' https://*.apple.com blob: 'unsafe-eval'; connect-src 'self' https://*.apple.com"]);
  assert.equal(csp, "script-src 'self' https://*.apple.com blob: 'unsafe-eval'; script-src-attr 'none'; connect-src 'self' https://*.apple.com; object-src 'none'; base-uri 'self'");
  assert.match(pageCsp([]), /^script-src 'self' https:\/\/\*\.apple\.com/);
  assert.doesNotMatch(pageCsp(["script-src 'self' 'unsafe-inline'"]), /unsafe-inline/);
});

test("Apple's pages only get the permissions they need", () => {
  const apple = "https://music.apple.com";
  for (const p of ["mediaKeySystem", "clipboard-sanitized-write", "fullscreen", "storage-access", "notifications"]) assert.equal(mayRequest(p, apple), true, p);
  for (const p of ["media", "geolocation", "clipboard-read", "openExternal", "hid", "serial", "usb", "display-capture"]) assert.equal(mayRequest(p, apple), false, p);
  assert.equal(mayCheck("media", apple), true); // names of the output devices
  assert.equal(mayRequest("fullscreen", "https://evil.com"), false);
});

test("network paths and import folders", () => {
  for (const p of ["\\\\evil\\share", "//evil/share", "\\/evil", "\\\\?\\UNC\\evil\\share"]) assert.equal(isNetworkPath(p), true, p);
  assert.equal(isNetworkPath("C:\\Music"), false);
  assert.equal(isAutoAddFolder("C:\\Users\\me\\Music\\Apple Music\\Media\\Automatically Add to Apple Music"), true);
  assert.equal(isAutoAddFolder("\\\\evil\\Automatically Add to Apple Music"), false);
  assert.equal(isAutoAddFolder("C:\\Windows"), false);
});

test("a next page link can't leave Apple's API", () => {
  assert.equal(splitNext("/v1/me/library/songs?offset=100").path, "/v1/me/library/songs");
  assert.throws(() => splitNext("https://x//evil.com/v1/a"));
  assert.equal(splitNext("https://evil.com/v1/a").path, "/v1/a"); // the other host is dropped
});

test("lyrics made to be huge don't freeze Orchard", () => {
  const t = performance.now();
  parseLRC("[00:01.00]" + "[".repeat(80_000));
  parseLRC("[00:01.00]".repeat(4000) + "<00:01.00>a".repeat(4000));
  parseLRC("[00:01.00]a\n".repeat(100_000));
  plainLyrics("a\n".repeat(400_000), "x");
  assert.ok(performance.now() - t < 1000);
  assert.equal(parseLRC("[00:01.00]Hello\n[00:02.00]World")?.lines.length, 2);
});
