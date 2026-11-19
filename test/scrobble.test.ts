import { test } from "node:test";
import assert from "node:assert/strict";
import { addListened, mainArtist, scrobbleThreshold } from "../src/ui/lib/scrobble.ts";

test("scrobble threshold: half the song or 4 minutes, never under 30 s songs", () => {
  assert.equal(scrobbleThreshold(20), null);
  assert.equal(scrobbleThreshold(200), 100);
  assert.equal(scrobbleThreshold(900), 240);
});

test("listened time ignores seeks and pauses", () => {
  let t = addListened(0, null, 0, true);
  t = addListened(t, 0, 1, true);
  t = addListened(t, 1, 2, true);
  t = addListened(t, 2, 120, true); // seek ahead
  t = addListened(t, 120, 121, false); // paused
  assert.equal(t, 2);
  assert.equal(mainArtist("Kanye West, Travis Scott"), "Kanye West");
});
