import { test } from "node:test";
import assert from "node:assert/strict";
import { canCheck, isStaleInstaller, notesToText, updateErrorMessage } from "../src/main/updateRules.ts";

test("release notes become plain text", () => {
  assert.equal(
    notesToText("<h2>New</h2>\n<ul>\n<li>Faster &amp; smaller</li>\n<li><a href=\"https://x\">Lyrics</a></li>\n</ul>\n<p>a<br>b</p>"),
    "New\n\n• Faster & smaller\n\n• Lyrics\n\na\nb"
  );
  assert.equal(notesToText('<img src=x onerror="alert(1)"><script>alert(2)</script>ok'), "ok");
  // Escaped tags are words, not markup, and stay as words.
  assert.equal(notesToText("use &lt;b&gt; &#39;here&#x27; &bogus;"), "use <b> 'here' &bogus;");
  assert.equal(notesToText([{ version: "1", note: "<p>one</p>" }, { note: null }]), "one");
  assert.equal(notesToText(undefined), "");
  assert.equal(notesToText("x".repeat(50), 10), `${"x".repeat(10)}…`);
});

test("failures are explained calmly", () => {
  const check = (e: unknown) => updateErrorMessage(e, "check");
  assert.match(check(new Error("net::ERR_INTERNET_DISCONNECTED")), /internet connection/);
  assert.match(check(Object.assign(new Error("Unable to find latest version: HttpError: 406"), { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" })), /No update has been published/);
  assert.match(check({ code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS", message: "No published versions on GitHub" }), /No update has been published/);
  // What GitHub really gives for a repository with no releases.
  assert.match(check({ code: "ERR_XML_MISSED_ELEMENT", message: "No published versions on GitHub" }), /No update has been published/);
  assert.match(check({ statusCode: 404 }), /No update has been published/);
  assert.match(check({ statusCode: 429 }), /limiting requests/);
  assert.match(check(new Error("HttpError: 403 rate limit exceeded")), /limiting requests/);
  // Offline wrapped in "no latest version" is still offline.
  assert.match(check({ code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND", message: "Error: net::ERR_NAME_NOT_RESOLVED" }), /internet connection/);
  assert.match(check(new Error("something odd")), /Couldn't check/);
  assert.match(updateErrorMessage({ code: "ERR_CHECKSUM_MISMATCH", message: "sha512 checksum mismatch" }, "download"), /thrown away/);
  assert.match(updateErrorMessage({ statusCode: 404 }, "download"), /missing/);
  assert.match(updateErrorMessage(new Error("spawn EACCES"), "install"), /installer/);
});

test("no check while one is running or downloaded", () => {
  assert.deepEqual(
    (["unsupported", "idle", "checking", "latest", "available", "downloading", "ready", "installing"] as const).filter(canCheck),
    ["idle", "latest", "available"]
  );
});

test("only installers we're already past are cleared away", () => {
  assert.equal(isStaleInstaller("Orchard-Setup-0.2.0.exe", "0.2.0"), true);
  assert.equal(isStaleInstaller("Orchard-Setup-0.2.0.exe", "0.10.0"), true);
  assert.equal(isStaleInstaller("Orchard-Setup-0.10.0.exe", "0.9.0"), false);
  assert.equal(isStaleInstaller("something.exe", "1.0.0"), false);
});
