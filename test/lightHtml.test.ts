import { test } from "node:test";
import assert from "node:assert/strict";
import { lightHtml } from "../src/ui/lib/lightHtml.ts";

test("keeps Apple's light formatting", () => {
  assert.equal(lightHtml("One<br/>two <i>three</i> &amp; <B>four</B>"), "One<br>two <i>three</i> &amp; <b>four</b>");
  assert.equal(lightHtml('<p class="x">Hi <a href="https://a.b">link</a></p>'), "Hi link");
  assert.equal(lightHtml("I <3 this, 5 > 4"), "I &lt;3 this, 5 &gt; 4");
});

test("nothing that could run code gets through", () => {
  const attacks = [
    `<b style="animation:spin 1s" onanimationstart="x()">a</b>`,
    `<b style='animation:spin 1s' onanimationstart='x()'>a</b>`,
    `<b style="animation:spin 1s"/onanimationstart="x()">a</b>`,
    `<b\nonclick=x()>a</b>`,
    `<b title=">" onclick="x()">a</b>`,
    `<img src=x onerror=x()>`,
    `<<b>script>x()<</b>/script>`,
    `<scr<b>ipt>x()</scr</b>ipt>`,
    `<!--><img src=x onerror=x()>-->`,
    `<svg/onload=x()>`,
    `<b onclick=x()`,
    `<i-x onclick=x()>`,
  ];
  // Whatever is left may only contain the five bare tags.
  for (const a of attacks) assert.doesNotMatch(lightHtml(a).replace(/<\/?(br|i|b|em|strong)>/g, ""), /[<>]/, a);
});

test("a huge or odd text doesn't hang", () => {
  const t = performance.now();
  lightHtml("<a".repeat(200_000));
  assert.ok(performance.now() - t < 1000);
});
