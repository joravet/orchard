import { test } from "node:test";
import assert from "node:assert/strict";
import { csvLine, parseArtistList, pickForWheel, toCsv } from "../src/ui/lib/listparse.ts";

test("csvLine handles quotes", () => {
  assert.deepEqual(csvLine('"Tyler, The Creator",yes,"say ""hi"""'), ["Tyler, The Creator", "yes", 'say "hi"']);
});

test("parseArtistList: header columns, plain lists, dedupe", () => {
  const sheet = parseArtistList("Artist,Genre,Listened\nTyler, The Creator,Rap,\n\"Tyler, The Creator\",Rap,yes\nLiSA,J-Pop,x\nmilet,J-Pop,\n");
  assert.deepEqual(sheet.map((r) => r.name), ["Tyler", "Tyler, The Creator", "LiSA", "milet"]);
  assert.equal(sheet[2].done, true);
  assert.equal(sheet[3].done, false);
  assert.equal(sheet[2].note, "J-Pop");
  const plain = parseArtistList("1. Ado\n- Kenshi Yonezu\n• Fujii Kaze\nado\nblink-182\n");
  assert.deepEqual(plain.map((r) => r.name), ["Ado", "Kenshi Yonezu", "Fujii Kaze", "blink-182"]);
  const tsv = parseArtistList("Name\tNotes\nBoa\tfrom a friend");
  assert.deepEqual(tsv, [{ name: "Boa", note: "from a friend", done: undefined }]);
});

test("pickForWheel always shows the winner", () => {
  const items = Array.from({ length: 100 }, (_, i) => i);
  for (let k = 0; k < 20; k++) {
    const r = pickForWheel(items, 16)!;
    assert.equal(r.shown.length, 16);
    assert.equal(r.shown[r.index], r.winner);
  }
  assert.equal(pickForWheel([], 16), null);
  assert.ok(toCsv([{ name: "A, B", status: "todo", addedAt: 0 }]).includes('"A, B",todo'));
});

test("buildReel lands the winner in the middle and every artist can win", async () => {
  const { buildReel } = await import("../src/ui/lib/listparse.ts");
  const items = Array.from({ length: 300 }, (_, i) => `a${i}`);
  const wins = new Set<string>();
  for (let k = 0; k < 6000; k++) {
    const r = buildReel(items, 40, "a7")!;
    assert.equal(r.strip[r.winnerAt], r.winner);
    assert.equal(r.strip[1], "a7");
    assert.ok(r.strip.length >= 40);
    wins.add(r.winner);
  }
  assert.ok(wins.size > 280, `only ${wins.size} distinct winners`);
  const one = buildReel(["solo"], 30)!;
  assert.equal(one.winner, "solo");
});
