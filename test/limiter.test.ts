import { test } from "node:test";
import assert from "node:assert/strict";
import { createLimiter } from "../src/ui/lib/limiter.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("limiter: never more than `max` requests at once", async () => {
  const lim = createLimiter(3, 1);
  let now = 0;
  let peak = 0;
  const job = () => lim.run(async () => {
    now++;
    peak = Math.max(peak, now);
    await sleep(5);
    now--;
  });
  await Promise.all(Array.from({ length: 20 }, job));
  assert.equal(peak, 3);
  assert.deepEqual(lim.stats(), { inFlight: 0, backgroundInFlight: 0, waiting: 0 });
});

test("limiter: background work uses at most its share and waits for foreground", async () => {
  const lim = createLimiter(4, 2);
  const order: string[] = [];
  let bgNow = 0;
  let bgPeak = 0;
  const bg = (i: number) =>
    lim.run(async () => {
      bgNow++;
      bgPeak = Math.max(bgPeak, bgNow);
      await sleep(10);
      bgNow--;
      order.push(`bg${i}`);
    }, true);
  const fg = (i: number) => lim.run(async () => {
    await sleep(10);
    order.push(`fg${i}`);
  });
  const bgJobs = Array.from({ length: 6 }, (_, i) => bg(i));
  await sleep(1); // background already running when the page asks for songs
  const fgJobs = Array.from({ length: 6 }, (_, i) => fg(i));
  await Promise.all([...bgJobs, ...fgJobs]);
  assert.equal(bgPeak, 2);
  // Every foreground job finished before the background jobs that were still waiting.
  const lastFg = Math.max(...order.map((x, i) => (x.startsWith("fg") ? i : -1)));
  const waitingBg = order.slice(2).filter((x) => x.startsWith("bg"));
  assert.ok(waitingBg.every((x) => order.indexOf(x) > lastFg - 2), order.join(","));
});

test("limiter: a page's requests start at once even while background work is queued", async () => {
  const lim = createLimiter(8, 2);
  const bgJobs = Array.from({ length: 10 }, () => lim.run(() => sleep(30), true));
  await sleep(1);
  assert.equal(lim.stats().backgroundInFlight, 2);
  const t0 = Date.now();
  const fgStarted: number[] = [];
  const fgJobs = Array.from({ length: 6 }, () => lim.run(async () => {
    fgStarted.push(Date.now() - t0);
    await sleep(5);
  }));
  await Promise.all(fgJobs);
  // 2 background + 6 foreground fit in 8 slots: no foreground request waited.
  assert.ok(Math.max(...fgStarted) < 10, `foreground waited ${Math.max(...fgStarted)} ms`);
  await Promise.all(bgJobs);
});

test("limiter: a failing job frees its slot and passes the error on", async () => {
  const lim = createLimiter(1, 1);
  await assert.rejects(lim.run(async () => {
    throw new Error("429");
  }), /429/);
  assert.equal(await lim.run(async () => "ok"), "ok");
});
