import { test } from "node:test";
import assert from "node:assert/strict";
import { activeLineIndex, parseExtraLines, parseLRC, parseTTML, parseTime } from "../src/ui/lib/lyrics-parse.ts";

test("parseTime handles TTML/LRC time formats", () => {
  assert.equal(parseTime("83.5"), 83.5);
  assert.equal(parseTime("83.5s"), 83.5);
  assert.equal(parseTime("1:23.5"), 83.5);
  assert.equal(parseTime("00:01:23.500"), 83.5);
  assert.equal(parseTime("1:02:03.4"), 3723.4);
});

test("word-synced TTML (syllable-lyrics)", () => {
  const ttml = `<tt xmlns="http://www.w3.org/ns/ttml" itunes:timing="Word"><body><div>
    <p begin="10.5" end="12.4"><span begin="10.5" end="10.9">Hel</span><span begin="10.9" end="11.3">lo</span> <span begin="11.4" end="12.4">world</span></p>
    <p begin="13.0" end="15.0"><span begin="13.0" end="14.0">It&apos;s</span> <span begin="14.0" end="15.0">me</span><span ttm:role="x-bg"><span begin="14.5" end="15">(yeah)</span></span></p>
  </div></body></tt>`;
  const l = parseTTML(ttml)!;
  assert.equal(l.sync, "word");
  assert.equal(l.lines.length, 2);
  assert.equal(l.lines[0].text, "Hello world");
  assert.deepEqual(l.lines[0].words!.map((w) => w.text), ["Hel", "lo ", "world"]);
  assert.equal(l.lines[0].words![2].start, 11.4);
  assert.equal(l.lines[1].text, "It's me(yeah)");
  assert.equal(l.lines[1].words!.at(-1)!.bg, true);
});

test("line-synced TTML", () => {
  const ttml = `<tt><body><div><p begin="00:00:05.000" end="00:00:08.000">First line</p><p begin="00:00:08.500">Second &amp; last</p></div></body></tt>`;
  const l = parseTTML(ttml)!;
  assert.equal(l.sync, "line");
  assert.equal(l.lines[1].text, "Second & last");
  assert.equal(l.lines[0].start, 5);
  assert.ok(l.lines[1].end > l.lines[1].start);
});

test("LRC with blank spacer lines and repeated stamps", () => {
  const lrc = "[ar:Someone]\n[00:01.00]One\n[00:04.50]\n[00:06.00][00:20.00]Chorus\n[00:09.25]Two";
  const l = parseLRC(lrc)!;
  assert.equal(l.sync, "line");
  assert.deepEqual(l.lines.map((x) => x.text), ["One", "Chorus", "Two", "Chorus"]);
  assert.equal(l.lines[0].end, 4.5);
  assert.equal(l.lines[1].start, 6);
  assert.equal(l.lines[3].start, 20);
});

test("enhanced LRC word timing", () => {
  const l = parseLRC("[00:10.00]<00:10.00>Hey <00:10.50>there <00:11.20>you")!;
  assert.equal(l.sync, "word");
  assert.deepEqual(l.lines[0].words!.map((w) => [w.text.trim(), w.start]), [["Hey", 10], ["there", 10.5], ["you", 11.2]]);
  assert.equal(l.lines[0].words![0].end, 10.5);
});

test("activeLineIndex binary search", () => {
  const lines = [0, 5, 10, 15].map((s) => ({ start: s, end: s + 4, text: String(s) }));
  assert.equal(activeLineIndex(lines, -1), -1);
  assert.equal(activeLineIndex(lines, 0), 0);
  assert.equal(activeLineIndex(lines, 9.9), 1);
  assert.equal(activeLineIndex(lines, 100), 3);
});

test("parseSongwriters: Apple TTML credits, decoded, unique, in order", async () => {
  const { parseSongwriters, parseTTML } = await import("../src/ui/lib/lyrics-parse.ts");
  const ttml = `<tt><head><metadata><iTunesMetadata><songwriters><songwriter>Dolores O&apos;Riordan</songwriter><songwriter>Noel Hogan</songwriter><songwriter>Noel Hogan</songwriter></songwriters></iTunesMetadata></metadata></head><body><div><p begin="1.0" end="2.0">Dream to me</p></div></body></tt>`;
  assert.deepEqual(parseSongwriters(ttml), ["Dolores O'Riordan", "Noel Hogan"]);
  assert.deepEqual(parseTTML(ttml)?.writers, ["Dolores O'Riordan", "Noel Hogan"]);
  assert.equal(parseTTML(`<tt><body><p begin="1" end="2">x</p></body></tt>`)?.writers, undefined);
});

test("splitComposers: catalog composer field to names", async () => {
  const { splitComposers } = await import("../src/ui/lib/lyrics-parse.ts");
  assert.deepEqual(splitComposers("Dolores O'Riordan & Noel Hogan"), ["Dolores O'Riordan", "Noel Hogan"]);
  assert.deepEqual(splitComposers("A, B & C / D"), ["A", "B", "C", "D"]);
  assert.deepEqual(splitComposers(undefined), []);
});

test("romanized and translated lines are matched by key", () => {
  const ttml = `<tt itunes:timing="Word"><head><metadata><iTunesMetadata>
    <translations><translation type="subtitle" xml:lang="en-US"><text for="L1">I&apos;m here</text><text for="L2">Hello</text></translation></translations>
    <transliterations><transliteration xml:lang="ja-Latn"><text for="L1"><span begin="1" end="2">boku</span> <span begin="2" end="3">wa</span></text><text for="L2">hello</text></transliteration></transliterations>
  </iTunesMetadata></head><body><div>
    <p begin="1" end="3" itunes:key="L1"><span begin="1" end="2">\u50d5</span><span begin="2" end="3">\u306f</span></p>
    <p begin="4" end="5" itunes:key="L2"><span begin="4" end="5">Hello</span></p>
  </div></body></tt>`;
  const l = parseTTML(ttml)!;
  assert.equal(l.lines.length, 2);
  assert.equal(l.lines[0].roman, "boku wa");
  assert.equal(l.lines[0].translation, "I'm here");
  assert.equal(l.lines[1].roman, undefined); // already in English
  assert.equal(l.lines[1].translation, undefined);
  assert.equal(parseExtraLines("<translations/>", "translation").size, 0);
});
