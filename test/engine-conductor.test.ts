import { test } from "node:test";
import assert from "node:assert/strict";
import { createConductor } from "../src/ui/engine/conductor.ts";
import { Superseded, type Clock, type LoadOptions, type Mixer, type MixSettings, type SlotId, type SongPlayer, type SongPlayerEvent } from "../src/ui/engine/types.ts";
import { PlaybackState as PS, RepeatMode, type MKMediaItem, type Resource } from "../src/ui/musickit/types.ts";

// ---------------------------------------------------------------------------
// Fakes: a clock we move by hand, players whose songs really advance with it,
// and a mixer that checks the level rules at every step.
// ---------------------------------------------------------------------------

class FakeClock implements Clock {
  t = 0;
  private n = 0;
  private timers = new Map<number, { at: number; fn: () => void; engine: boolean }>();
  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number, engine = true) {
    this.timers.set(++this.n, { at: this.t + Math.max(0, ms), fn, engine });
    return this.n;
  }
  clearTimeout(id: unknown) {
    this.timers.delete(id as number);
  }
  /** Timers the engine has set (the fakes' own don't count). */
  engineTimers() {
    return [...this.timers.values()].filter((x) => x.engine).length;
  }
  /** Runs the next timer due before `until`; false if there is none. */
  step(until: number): boolean {
    let id = -1;
    let at = Infinity;
    for (const [k, v] of this.timers) if (v.at < at) (id = k), (at = v.at);
    if (at > until) return false;
    const { fn } = this.timers.get(id)!;
    this.timers.delete(id);
    this.t = Math.max(this.t, at);
    fn();
    return true;
  }
}

const flush = () => new Promise<void>((r) => setImmediate(r));

class FakePlayer implements SongPlayer {
  readonly slot: SlotId;
  w: World;
  item: MKMediaItem | null = null;
  isLoading = false;
  loads: string[] = [];
  plays = 0;
  stalled = false;
  private epoch = 0;
  private playEpoch = 0;
  private seekEpoch = 0;
  private wantPlay = false;
  private moving = false;
  private base = 0;
  private since = 0;
  private endTimer: unknown = null;
  private cb: (e: SongPlayerEvent) => void = () => {};
  constructor(slot: SlotId, w: World) {
    this.slot = slot;
    this.w = w;
  }
  private wait(ms: number) {
    return new Promise<void>((r) => this.w.clock.setTimeout(r, ms, false));
  }
  private setMoving(on: boolean) {
    this.base = this.time();
    this.since = this.w.clock.t;
    this.moving = on;
    this.w.clock.clearTimeout(this.endTimer);
    if (on) this.endTimer = this.w.clock.setTimeout(() => this.end(), ((this.length() - this.base) / this.w.set.speed) * 1000, false);
    this.w.sample();
  }
  private end() {
    this.setMoving(false);
    this.base = this.length();
    this.wantPlay = false;
    this.w.ended.push(`${this.item!.title}@${Math.round(this.w.clock.t)}`);
    if (!this.w.noEnded) this.fire({ type: "ended" });
  }
  /** The speed changed while playing. */
  respeed(change: () => void) {
    this.base = this.time();
    this.since = this.w.clock.t;
    change();
    if (this.moving) this.setMoving(true);
  }
  fire(e: SongPlayerEvent) {
    this.cb(e);
  }
  async load(item: MKMediaItem, at = 0, _opts: LoadOptions = {}) {
    if (this.w.mixer.level(this.slot) !== 0) this.w.broken.push(`load(${item.title}) on a slot that can be heard`);
    const e = ++this.epoch;
    this.setMoving(false);
    this.wantPlay = false;
    this.stalled = false;
    this.item = item;
    this.isLoading = true;
    this.base = at;
    this.loads.push(item.title!);
    await this.wait(this.w.loadMs(item));
    if (e !== this.epoch) throw new Superseded();
    this.isLoading = false;
    const err = this.w.failLoad(item);
    if (err) {
      this.item = null;
      throw err;
    }
  }
  async play() {
    if (!this.item || this.isLoading) throw new Error("play() without a loaded song");
    this.plays++;
    this.wantPlay = true;
    const e = this.epoch;
    const p = ++this.playEpoch;
    await this.wait(this.w.playMs);
    if (e !== this.epoch) throw new Superseded();
    if (p !== this.playEpoch) {
      if (this.wantPlay || this.w.lax) return;
      throw Object.assign(new Error("interrupted by a call to pause"), { name: "AbortError" });
    }
    const err = this.w.failPlay(this.item!);
    if (err) throw err;
    if (!this.moving) this.setMoving(true);
  }
  async pause() {
    this.playEpoch++;
    this.wantPlay = false;
    this.setMoving(false);
  }
  async seek(seconds: number) {
    const e = this.epoch;
    const n = ++this.seekEpoch;
    await this.wait(this.w.seekMs);
    if (e !== this.epoch || n !== this.seekEpoch) throw new Superseded();
    const was = this.moving;
    this.setMoving(false);
    this.base = seconds;
    if (was) this.setMoving(true);
  }
  stop() {
    this.epoch++;
    this.playEpoch++;
    this.setMoving(false);
    this.item = null;
    this.isLoading = false;
    this.wantPlay = false;
    this.base = 0;
  }
  time() {
    return this.moving ? Math.min(this.length(), this.base + ((this.w.clock.t - this.since) / 1000) * this.w.set.speed) : this.base;
  }
  length() {
    return this.item ? this.item.playbackDuration! / 1000 : 0;
  }
  duration() {
    return this.isLoading || this.w.noDuration ? 0 : this.length();
  }
  playing() {
    return this.moving;
  }
  onEvent(cb: (e: SongPlayerEvent) => void) {
    this.cb = cb;
  }
  stall() {
    this.setMoving(false);
    this.fire({ type: "waiting" });
  }
  unstall() {
    this.setMoving(true);
    this.fire({ type: "playing" });
  }
  interrupt() {
    this.wantPlay = false;
    this.setMoving(false);
    this.fire({ type: "interrupted" });
  }
}

type Fade = { from: number; to: number; t0: number; ms: number };
class FakeMixer implements Mixer {
  w: World;
  fades: Record<SlotId, Fade> = { a: { from: 0, to: 0, t0: 0, ms: 0 }, b: { from: 0, to: 0, t0: 0, ms: 0 } };
  songs: Record<SlotId, string | null> = { a: null, b: null };
  live: SlotId = "a";
  loudness: number | null = -20;
  constructor(w: World) {
    this.w = w;
  }
  fade(slot: SlotId, to: number, seconds: number) {
    this.fades[slot] = { from: this.level(slot), to, t0: this.w.clock.t, ms: seconds * 1000 };
    this.w.sample();
  }
  level(slot: SlotId) {
    const f = this.fades[slot];
    const x = f.ms <= 0 ? 1 : Math.min(1, (this.w.clock.t - f.t0) / f.ms);
    return f.from + (f.to - f.from) * x;
  }
  setSong(slot: SlotId, id: string | null) {
    this.songs[slot] = id;
  }
  setLive(slot: SlotId) {
    this.live = slot;
  }
  loudnessNow() {
    return this.loudness;
  }
}

class World {
  clock = new FakeClock();
  set: MixSettings = { crossfade: 0, trimSilence: false, smoothSkip: true, holdAtEnd: false, speed: 1 };
  mixer = new FakeMixer(this);
  a = new FakePlayer("a", this);
  b = new FakePlayer("b", this);
  playMs = 10;
  seekMs = 60;
  noEnded = false;
  /** play() resolves even when a pause replaced it. */
  lax = false;
  noDuration = false;
  loadMs: (item: MKMediaItem) => number = () => 400;
  failLoad: (item: MKMediaItem) => unknown = () => null;
  failPlay: (item: MKMediaItem) => unknown = () => null;
  /** Songs in the order they became audible. */
  heard: string[] = [];
  /** "title@ms" of each natural end. */
  ended: string[] = [];
  /** Every engine event, with the state at that moment. */
  events: string[] = [];
  errors: { song: string | undefined; error: unknown }[] = [];
  logs: unknown[][] = [];
  engine = createConductor({ players: { a: this.a, b: this.b }, mixer: this.mixer, settings: () => this.set, clock: this.clock, log: (...x) => this.logs.push(x) });
  private sounding: Record<SlotId, string | null> = { a: null, b: null };

  constructor(set: Partial<MixSettings> = {}) {
    Object.assign(this.set, set);
    const e = this.engine;
    for (const n of ["playbackStateDidChange", "nowPlayingItemDidChange", "queueItemsDidChange", "queuePositionDidChange", "playbackTimeDidChange", "playbackDurationDidChange", "repeatModeDidChange"]) {
      e.addEventListener(n, () => {
        const v = { playbackStateDidChange: e.playbackState, nowPlayingItemDidChange: e.nowPlayingItem?.title, queuePositionDidChange: e.queue.position }[n];
        this.events.push(v === undefined ? n : `${n}:${v}`);
        if (e.isPlaying !== (e.playbackState === PS.playing)) this.broken.push("isPlaying and playbackState disagree");
      });
    }
    e.addEventListener("mediaPlaybackError", (error) => this.errors.push({ song: e.nowPlayingItem?.title, error }));
  }

  /** Rules broken so far. Collected, since the engine would catch an assertion thrown from inside a fake. */
  broken: string[] = [];

  /** Checks who can be heard. Two at once only while one is on its way out. */
  sample() {
    const on = ([this.a, this.b] as FakePlayer[]).filter((p) => p.playing() && this.mixer.level(p.slot) > 0);
    for (const p of [this.a, this.b]) {
      const name = on.includes(p) ? p.item!.title! : null;
      if (name && this.sounding[p.slot] !== name) this.heard.push(name);
      this.sounding[p.slot] = name;
    }
    if (on.length === 2) {
      const leaving = on.some((p) => this.mixer.fades[p.slot].to === 0 || p.length() - p.time() < 0.05 * this.set.speed) || (this.mixer.loudness ?? 0) < -55; // (trimmed: the old one is silent)
      if (!leaving) this.broken.push(`two songs at full level: ${on.map((p) => `${p.item!.title} ${p.time()}`).join(", ")}`);
    }
  }

  async run(ms: number) {
    const until = this.clock.t + ms;
    await flush();
    while (this.clock.step(until)) {
      this.sample();
      await flush();
    }
    this.clock.t = until;
    this.sample();
    assert.deepEqual(this.broken, []);
  }
  /** Runs until the condition holds. */
  async until(cond: () => boolean, max = 600_000) {
    const end = this.clock.t + max;
    await flush();
    while (!cond()) {
      if (!this.clock.step(end)) assert.fail("never happened");
      this.sample();
      await flush();
    }
    assert.deepEqual(this.broken, []);
  }
  get live() {
    return this.mixer.live === "a" ? this.a : this.b;
  }
  get other() {
    return this.mixer.live === "a" ? this.b : this.a;
  }
  get now() {
    return this.engine.nowPlayingItem?.title;
  }
  /** Until this much of the current song is left. */
  untilLeft(seconds: number) {
    return this.until(() => this.engine.isPlaying && this.engine.currentPlaybackDuration - this.engine.currentPlaybackTime <= seconds);
  }
  /** Exactly the current song sounds, at full level, and nothing else. */
  settled() {
    assert.equal(this.engine.playbackState, PS.playing);
    assert.equal(this.live.item, this.engine.nowPlayingItem);
    assert.ok(this.live.playing());
    assert.equal(this.mixer.level(this.live.slot), 1);
    assert.ok(!this.other.playing() || this.mixer.level(this.other.slot) === 0);
    assert.equal(this.mixer.songs[this.live.slot], this.engine.nowPlayingItem!.id);
  }
  silent() {
    assert.equal(this.engine.isPlaying, false);
    assert.ok(!this.a.playing() && !this.b.playing());
  }
}

const song = (name: string, seconds = 60): Resource => ({ id: `id-${name}`, type: "songs", attributes: { name, durationInMillis: seconds * 1000, playParams: { id: `id-${name}`, kind: "song" } } });
const songs = (names: string, seconds = 60) => names.split(" ").map((n) => song(n, seconds));
const count = (w: World, prefix: string) => w.events.filter((e) => e.startsWith(prefix)).length;

async function playing(set: Partial<MixSettings> = {}, list = songs("A B C D"), startWith = 0) {
  const w = new World(set);
  await w.engine.setQueue({ items: list, startWith, startPlaying: false });
  void w.engine.play();
  await w.run(1000);
  w.settled();
  return w;
}

// ---------------------------------------------------------------------------

test("setQueue shows the song without starting; play() loads and starts it", async () => {
  const w = new World();
  await w.engine.setQueue({ items: songs("A B C"), startWith: 1 });
  assert.equal(w.now, "B");
  assert.equal(w.engine.queue.position, 1);
  assert.equal(w.engine.queue.length, 3);
  assert.equal(w.engine.currentPlaybackDuration, 60); // from the item: nothing is loaded
  await w.run(5000);
  assert.deepEqual([w.a.loads, w.b.loads], [[], []]);
  assert.equal(w.clock.engineTimers(), 0);
  let done = false;
  void w.engine.play().then(() => (done = true));
  await w.run(100);
  assert.equal(w.engine.playbackState, PS.loading);
  assert.equal(done, false);
  await w.run(600);
  assert.ok(done);
  w.settled();
  assert.deepEqual(w.heard, ["B"]);
});

test("a restored song starts where seekToTime put it", async () => {
  const w = new World();
  await w.engine.setQueue({ items: songs("A B") });
  await w.engine.seekToTime(31);
  assert.equal(w.engine.currentPlaybackTime, 31);
  void w.engine.play();
  await w.run(410);
  assert.ok(Math.abs(w.engine.currentPlaybackTime - 31) < 0.05);
  await w.run(500);
  w.settled();
});

test("a seek while loading is done before the song starts", async () => {
  const w = new World();
  await w.engine.setQueue({ items: songs("A B") });
  void w.engine.play();
  await w.run(100);
  void w.engine.seekToTime(20);
  assert.equal(w.engine.currentPlaybackTime, 20);
  await w.run(1000);
  assert.ok(w.engine.currentPlaybackTime > 20 && w.engine.currentPlaybackTime < 21);
});

test("the next song is loaded after about 3 s, and sooner near the end", async () => {
  const w = await playing({}, songs("A B C", 200));
  assert.deepEqual(w.b.loads, []);
  await w.run(3000);
  assert.deepEqual(w.b.loads, ["B"]);
  const s = await playing({}, songs("A B", 20));
  assert.deepEqual(s.b.loads, ["B"]);
});

test("time events come about four times a second, and not while paused", async () => {
  const w = await playing({}, songs("A B", 200));
  w.events = [];
  await w.run(10_000);
  const n = count(w, "playbackTimeDidChange");
  assert.ok(n >= 38 && n <= 42, `${n}`);
  await w.engine.pause();
  await w.run(1000);
  w.events = [];
  await w.run(10_000);
  assert.deepEqual(w.events, []);
  assert.equal(w.clock.engineTimers(), 0);
});

test("gapless: a next song that starts early doesn't cut the old one's last moments", async () => {
  const w = await playing();
  w.playMs = 2;
  await w.until(() => w.now === "B");
  assert.ok(w.a.playing());
  assert.equal(w.mixer.level("a"), 1);
  await w.run(500);
  assert.equal(w.ended.length, 1);
  w.settled();
});

test("crossfade: overlaps over the time left, and the change shows at its start", async () => {
  const w = await playing({ crossfade: 6 });
  await w.untilLeft(6.2);
  assert.equal(w.now, "A");
  await w.run(300);
  assert.equal(w.now, "B");
  assert.equal(w.engine.queue.position, 1);
  assert.ok(w.a.playing() && w.b.playing());
  await w.run(2900);
  const [up, down] = [w.mixer.level("b"), w.mixer.level("a")];
  assert.ok(Math.abs(up - 0.5) < 0.05 && Math.abs(down - 0.5) < 0.05, `${up} ${down}`);
  await w.run(7000);
  w.settled();
  assert.deepEqual(w.a.loads, ["A", "C"]);
  assert.deepEqual(w.heard, ["A", "B"]);
  assert.ok(!w.events.includes(`playbackStateDidChange:${PS.ended}`));
});

test("crossfade is at most a third of either song", async () => {
  const w = await playing({ crossfade: 12 }, [song("A", 60), song("B", 15), song("C", 60)]);
  await w.untilLeft(5.3);
  assert.equal(w.now, "A");
  await w.run(400);
  assert.equal(w.now, "B");
  await w.until(() => w.now === "C");
  assert.ok(w.other.duration() - w.other.time() <= 5.01);
});

test("gapless: the next song starts within a few ms of the end, at full level, nothing cut", async () => {
  const w = await playing();
  await w.until(() => w.now === "B");
  const left = w.a.duration() - w.a.time();
  assert.ok(left >= 0 && left < 0.02, `${left}`);
  assert.equal(w.mixer.level("b"), 1);
  await w.run(500);
  assert.equal(w.ended.length, 1); // A ran to its very end
  w.settled();
  assert.ok(!w.events.includes(`playbackStateDidChange:${PS.ended}`));
  assert.equal(count(w, `playbackStateDidChange:${PS.playing}`), 1);
});

for (const speed of [1.5, 0.75]) {
  test(`speed ${speed}: gapless still waits for the real end`, async () => {
    const w = await playing({ speed });
    await w.until(() => w.now === "B");
    const left = (w.a.duration() - w.a.time()) / speed;
    assert.ok(left >= 0 && left < 0.02, `${left}`);
    await w.run(500);
    assert.equal(w.ended.length, 1);
    w.settled();
  });

  test(`speed ${speed}: the crossfade lasts its seconds in real time`, async () => {
    const w = await playing({ speed, crossfade: 6 });
    await w.until(() => w.now === "B");
    assert.ok(Math.abs((w.a.duration() - w.a.time()) / speed - 6) < 0.05);
    const t = w.clock.t;
    await w.until(() => !w.a.playing());
    assert.ok(Math.abs(w.clock.t - t - 6000) < 50);
    await w.run(100);
    w.settled();
  });
}

test("slowing down just before the end doesn't cut the song", async () => {
  const w = await playing({ speed: 1.5 });
  await w.untilLeft(0.2);
  w.a.respeed(() => (w.set.speed = 0.75));
  await w.until(() => w.now === "B");
  assert.ok(w.a.duration() - w.a.time() < 0.02);
  await w.run(500);
  assert.equal(w.ended.length, 1);
  w.settled();
});

test("no measured length: the end itself triggers the change", async () => {
  const w = await playing();
  w.noDuration = true;
  await w.until(() => w.now === "B");
  assert.equal(w.ended.length, 1);
  await w.run(100);
  w.settled();
});

test("a stall at the very end without an 'ended' counts as the end", async () => {
  const w = await playing();
  w.set.holdAtEnd = true;
  w.noEnded = true;
  await w.untilLeft(0.02);
  w.set.holdAtEnd = false;
  w.a.fire({ type: "waiting" });
  assert.ok(w.engine.isPlaying);
  await w.run(3000);
  assert.equal(w.now, "B");
  w.settled();
});

test("next song not ready in time: the current one finishes, then it loads", async () => {
  const w = new World({ crossfade: 5 });
  w.loadMs = (i) => (i.title === "B" ? 90_000 : 400);
  await w.engine.setQueue({ items: songs("A B C") });
  void w.engine.play();
  await w.until(() => w.now === "B");
  assert.equal(w.ended.length, 1);
  assert.equal(w.engine.playbackState, PS.loading);
  assert.equal(w.engine.currentPlaybackTime, 0);
  assert.ok(w.events.includes(`playbackStateDidChange:${PS.ended}`));
  assert.deepEqual(w.b.loads, ["B"]); // the load that was running goes on
  await w.run(60_000);
  w.settled();
});

test("end of the queue: completed; play() then starts again, or goes on with added songs", async () => {
  const w = await playing({ crossfade: 5 }, songs("A B", 20), 1);
  await w.until(() => w.engine.playbackState === PS.completed);
  w.silent();
  assert.equal(w.engine.currentPlaybackTime, 20);
  await w.run(1000);
  assert.equal(w.clock.engineTimers(), 0);
  void w.engine.play();
  await w.run(1000);
  assert.equal(w.now, "B");
  w.settled();
  await w.until(() => w.engine.playbackState === PS.completed);
  await w.engine.playLater({ items: songs("X") });
  void w.engine.play();
  await w.run(1000);
  assert.equal(w.now, "X");
  w.settled();
});

test("trim silence: moves on after 1.5 s of silence near the end", async () => {
  for (const crossfade of [0, 5]) {
    const w = await playing({ trimSilence: true, crossfade });
    w.mixer.loudness = null;
    await w.untilLeft(20);
    assert.equal(w.now, "A");
    w.mixer.loudness = -70;
    await w.run(1300);
    assert.equal(w.now, "A");
    await w.run(600);
    assert.equal(w.now, "B");
    await w.run(400);
    w.settled();
  }
});

test("trim silence: not in the middle of a song, not when a sound comes back", async () => {
  const w = await playing({ trimSilence: true }, songs("A B", 100));
  w.mixer.loudness = -Infinity;
  await w.untilLeft(26);
  assert.equal(w.now, "A");
  w.mixer.loudness = -20;
  await w.untilLeft(20);
  w.mixer.loudness = -60;
  await w.run(1000);
  w.mixer.loudness = -30;
  await w.run(300);
  w.mixer.loudness = -60;
  await w.run(1000);
  assert.equal(w.now, "A");
});

test("holdAtEnd: plays to the end and pauses there", async () => {
  const w = await playing({ holdAtEnd: true, crossfade: 5, trimSilence: true });
  w.mixer.loudness = -80;
  await w.until(() => !w.engine.isPlaying);
  assert.equal(w.now, "A");
  assert.equal(w.engine.playbackState, PS.paused);
  assert.equal(w.ended.length, 1);
  assert.equal(w.engine.currentPlaybackTime, 60);
  await w.run(5000);
  w.silent();
  assert.deepEqual(w.heard, ["A"]);
  w.set.holdAtEnd = false;
  void w.engine.play();
  await w.run(1000);
  assert.equal(w.now, "B");
  w.settled();
});

test("repeat one: the song starts over and counts again; Next still moves on", async () => {
  const w = await playing({ crossfade: 5 });
  w.engine.repeatMode = RepeatMode.one;
  assert.equal(w.events.filter((e) => e === "repeatModeDidChange").length, 1);
  w.events = [];
  await w.run(130_000);
  assert.equal(w.now, "A");
  assert.equal(count(w, "nowPlayingItemDidChange:A"), 2);
  assert.equal(count(w, "queuePositionDidChange"), 0);
  w.settled();
  void w.engine.skipToNextItem();
  await w.run(1000);
  assert.equal(w.now, "B");
  w.settled();
});

test("repeat all wraps, with crossfade, also with a single song", async () => {
  const w = await playing({ crossfade: 5 }, songs("A B"), 1);
  w.engine.repeatMode = RepeatMode.all;
  await w.until(() => w.now === "A");
  assert.ok(w.a.playing() && w.b.playing());
  await w.run(6000);
  w.settled();
  const one = await playing({ crossfade: 5 }, songs("A"));
  one.engine.repeatMode = RepeatMode.all;
  one.events = [];
  await one.run(120_000);
  assert.equal(count(one, "nowPlayingItemDidChange:A"), 2);
  one.settled();
});

test("skip: the UI follows at once, the preloaded song is used, short fades", async () => {
  const w = await playing({}, songs("A B C", 200));
  await w.run(4000);
  let done = false;
  void w.engine.skipToNextItem().then(() => (done = true));
  assert.equal(w.now, "B");
  assert.equal(w.engine.queue.position, 1);
  assert.equal(w.engine.currentPlaybackTime, 0);
  await w.run(80);
  assert.ok(done);
  assert.ok(w.mixer.level("a") > 0 && w.mixer.level("a") < 1);
  assert.ok(w.mixer.level("b") > 0 && w.mixer.level("b") < 1);
  await w.run(300);
  w.settled();
  assert.deepEqual(w.b.loads, ["B"]);
  assert.equal(w.a.item, null);
});

test("skip without smoothSkip: at once, at full level", async () => {
  const w = await playing({ smoothSkip: false }, songs("A B C", 200));
  await w.run(4000);
  void w.engine.skipToNextItem();
  assert.equal(w.a.playing(), false);
  await w.run(15);
  w.settled();
});

test("Next on the last song stays; Previous on the first starts it over", async () => {
  const w = await playing({}, songs("A B"), 1);
  w.events = [];
  await w.engine.skipToNextItem();
  assert.equal(w.now, "B");
  assert.ok(w.engine.isPlaying);
  void w.engine.skipToPreviousItem();
  await w.run(5000);
  assert.equal(w.now, "A");
  void w.engine.skipToPreviousItem();
  await w.run(100);
  assert.ok(w.engine.currentPlaybackTime < 0.2);
  w.settled();
  w.engine.repeatMode = RepeatMode.all;
  void w.engine.changeToMediaAtIndex(1);
  await w.run(1000);
  void w.engine.skipToNextItem();
  assert.equal(w.now, "A");
});

test("rapid skips: the latest wins and nothing in between is heard", async () => {
  const w = await playing({}, songs("A B C D E F", 200));
  const waits: Promise<void>[] = [];
  for (let i = 0; i < 4; i++) {
    waits.push(w.engine.skipToNextItem());
    await w.run(60);
  }
  await w.run(1500);
  await Promise.all(waits); // no caller is left hanging
  assert.equal(w.now, "E");
  assert.deepEqual(w.heard, ["A", "E"]);
  w.settled();
});

test("a skip starts the song even when paused", async () => {
  const w = await playing();
  await w.engine.pause();
  await w.run(500);
  void w.engine.changeToMediaAtIndex(2);
  await w.run(1000);
  assert.equal(w.now, "C");
  w.settled();
});

test("skip in the middle of a crossfade, forwards and back", async () => {
  for (const to of [2, 0]) {
    const w = await playing({ crossfade: 6 });
    await w.until(() => w.now === "B");
    await w.run(2000);
    void w.engine.changeToMediaAtIndex(to);
    await w.run(200);
    assert.ok(!w.a.playing() && !w.b.playing());
    await w.run(1000);
    assert.equal(w.now, to ? "C" : "A");
    w.settled();
  }
});

test("pause and resume: fades, and the song goes on where it was", async () => {
  const w = await playing();
  void w.engine.pause();
  assert.equal(w.engine.playbackState, PS.paused);
  assert.ok(w.a.playing());
  await w.run(200);
  w.silent();
  const t = w.engine.currentPlaybackTime;
  await w.run(5000);
  assert.equal(w.engine.currentPlaybackTime, t);
  void w.engine.play();
  await w.run(100);
  assert.ok(w.engine.isPlaying);
  assert.ok(w.mixer.level("a") > 0 && w.mixer.level("a") < 1);
  await w.run(300);
  w.settled();
});

test("play/pause in quick succession ends in the last state", async () => {
  for (const gap of [0, 5, 50, 200]) {
    const w = await playing();
    for (let i = 0; i < 5; i++) {
      void w.engine.pause();
      await w.run(gap);
      void w.engine.play();
      await w.run(gap);
    }
    await w.run(1000);
    w.settled();
    void w.engine.play();
    void w.engine.pause();
    void w.engine.play();
    void w.engine.pause();
    await w.run(1000);
    assert.equal(w.engine.playbackState, PS.paused);
    w.silent();
  }
});

test("a pause while loading wins, and play() then still works", async () => {
  const w = new World();
  await w.engine.setQueue({ items: songs("A B") });
  const p = w.engine.play();
  await w.run(200);
  void w.engine.pause();
  await p; // not left hanging
  assert.equal(w.engine.playbackState, PS.paused);
  await w.run(2000);
  assert.deepEqual(w.heard, []);
  w.silent();
  void w.engine.play();
  await w.run(500);
  w.settled();
  assert.deepEqual(w.a.loads, ["A"]);
});

test("pause in the middle of a crossfade, then resume", async () => {
  const w = await playing({ crossfade: 6 });
  await w.until(() => w.now === "B");
  await w.run(2000);
  void w.engine.pause();
  await w.run(200);
  w.silent();
  assert.equal(w.now, "B");
  void w.engine.play();
  await w.run(500);
  w.settled();
});

test("pause just as the next song is being started", async () => {
  const w = await playing();
  await w.until(() => w.b.plays === 1);
  assert.equal(w.now, "A");
  void w.engine.pause();
  await w.run(500);
  w.silent();
  assert.equal(w.now, "A");
  void w.engine.play();
  await w.run(2000);
  assert.equal(w.now, "B");
  w.settled();
});

test("seek: time says the target until the player is there", async () => {
  const w = await playing();
  w.events = [];
  void w.engine.seekToTime(40);
  assert.equal(w.engine.currentPlaybackTime, 40);
  assert.equal(w.events[0], "playbackTimeDidChange");
  await w.run(30);
  assert.equal(w.engine.currentPlaybackTime, 40);
  await w.run(100);
  assert.ok(w.engine.currentPlaybackTime >= 40 && w.engine.currentPlaybackTime < 40.2);
  w.settled();
});

test("two seeks in a row: the latest wins and time never says otherwise", async () => {
  const w = await playing();
  void w.engine.seekToTime(40);
  await w.run(20);
  void w.engine.seekToTime(20);
  for (let i = 0; i < 20; i++) {
    const t = w.engine.currentPlaybackTime;
    assert.ok(t >= 20 && t < 20.2, `${t}`);
    await w.run(5);
  }
  w.settled();
});

test("seek into the last seconds: crossfades over what's left, or loads late", async () => {
  const w = await playing({ crossfade: 8 }, songs("A B C", 200));
  await w.run(5000);
  void w.engine.seekToTime(197);
  await w.run(200);
  assert.equal(w.now, "B");
  await w.run(3000);
  w.settled();
  const cold = await playing({}, songs("A B C", 200));
  void cold.engine.seekToTime(199.9);
  await cold.run(1500);
  assert.equal(cold.now, "B");
  cold.settled();
  assert.deepEqual(cold.ended.length, 1);
});

test("seek during a crossfade moves the new song and ends the old one", async () => {
  const w = await playing({ crossfade: 6 });
  await w.until(() => w.now === "B");
  await w.run(1000);
  void w.engine.seekToTime(30);
  await w.run(150);
  w.settled();
  assert.equal(w.now, "B");
  assert.ok(w.engine.currentPlaybackTime >= 30);
  assert.equal(w.a.item, null);
});

test("a seek back while the song is ending keeps that song", async () => {
  const w = await playing({ holdAtEnd: true });
  await w.untilLeft(0.03);
  void w.engine.seekToTime(10);
  w.a.fire({ type: "ended" });
  await w.run(1000);
  assert.equal(w.now, "A");
  w.settled();
});

test("setQueue while playing stops the sound and shows the new song", async () => {
  const w = await playing();
  await w.run(4000);
  await w.engine.setQueue({ items: songs("X Y"), startWith: 1 });
  assert.equal(w.now, "Y");
  assert.equal(w.engine.isPlaying, false);
  await w.run(300);
  w.silent();
  await w.run(3000);
  assert.deepEqual(w.heard, ["A"]);
});

test("setQueue in the middle of a crossfade, starting at once", async () => {
  const w = await playing({ crossfade: 6 });
  await w.until(() => w.now === "B");
  await w.run(2000);
  void w.engine.setQueue({ items: songs("X Y"), startPlaying: true });
  assert.equal(w.now, "X");
  await w.run(1000);
  w.settled();
  assert.deepEqual(w.heard, ["A", "B", "X"]);
});

test("queue edits: the new next song is preloaded, and items keep their identity", async () => {
  const w = await playing({}, songs("A B C", 200));
  await w.run(4000);
  const c = w.engine.queue.items[2];
  w.events = [];
  await w.engine.playNext({ items: songs("X Y") });
  assert.equal(count(w, "queueItemsDidChange"), 1);
  await w.run(100);
  assert.deepEqual(w.b.loads, ["B"]);
  await w.run(1000);
  assert.deepEqual(w.b.loads, ["B", "X"]);
  assert.equal(w.engine.queue.items[4], c);
  w.events = [];
  w.engine.removeAt([0, 1]);
  w.engine.move(3, 1);
  w.engine.move(9, 1);
  assert.equal(count(w, "queueItemsDidChange"), 2);
  assert.deepEqual(w.engine.queue.items.map((x) => x.title), ["A", "C", "Y", "B"]);
  assert.equal(w.engine.queue.items[1], c);
});

test("a queue edit just as the next song starts: the right song follows", async () => {
  for (const crossfade of [0, 5]) {
    const w = await playing({ crossfade });
    await w.until(() => w.b.plays === 1);
    assert.equal(w.now, "A");
    w.engine.removeAt([1]);
    await w.run(8000);
    assert.equal(w.now, "C");
    w.settled();
    assert.deepEqual(w.heard.filter((x, i, l) => x !== l[i - 1] && x !== "B"), ["A", "C"]);
  }
});

test("the same song twice in a row plays twice", async () => {
  const s = song("A", 40);
  const w = await playing({ crossfade: 4 }, [s, s, song("B")]);
  await w.run(45_000);
  assert.equal(w.engine.queue.position, 1);
  w.settled();
  await w.run(38_000);
  assert.equal(w.now, "B");
});

test("a failed preload is quiet, retried at the change, and only then reported", async () => {
  const w = new World();
  const broken = new Error("NOT_FOUND");
  let tries = 0;
  w.failLoad = (i) => (i.title === "B" && ++tries ? broken : null);
  await w.engine.setQueue({ items: songs("A B C") });
  void w.engine.play();
  await w.untilLeft(0.5);
  assert.ok(tries >= 1);
  assert.deepEqual(w.errors, []);
  w.settled();
  await w.run(3000);
  assert.deepEqual(w.errors, [{ song: "B", error: broken }]);
  assert.equal(w.engine.playbackState, PS.paused);
  w.silent();
  void w.engine.skipToNextItem();
  await w.run(1000);
  assert.equal(w.now, "C");
  w.settled();
});

test("a preload that fails once is no problem", async () => {
  const w = new World({ crossfade: 5 });
  let tries = 0;
  w.failLoad = (i) => (i.title === "B" && !tries++ ? new Error("x") : null);
  await w.engine.setQueue({ items: songs("A B C") });
  void w.engine.play();
  await w.until(() => w.now === "B");
  assert.ok(w.a.playing());
  assert.deepEqual(w.errors, []);
});

test("a prepared song that won't play is loaded again after the current one", async () => {
  const w = await playing({ crossfade: 5 });
  let fails = 1;
  w.failPlay = (i) => (i.title === "B" && fails-- > 0 ? new Error("x") : null);
  await w.run(65_000);
  assert.equal(w.now, "B");
  assert.equal(w.ended.length, 1);
  assert.deepEqual(w.errors, []);
  w.settled();
});

test("skipping to a prepared song that won't play: loaded once more, nothing reported", async () => {
  const w = await playing({}, songs("A B C", 200));
  await w.run(4000);
  let fails = 1;
  w.failPlay = () => (fails-- > 0 ? new Error("x") : null);
  void w.engine.skipToNextItem();
  await w.run(1500);
  assert.deepEqual(w.errors, []);
  assert.deepEqual(w.b.loads, ["B", "B"]);
  w.settled();
});

test("a pause while the song is just starting wins, even if the player says it plays", async () => {
  const w = new World();
  w.lax = true;
  await w.engine.setQueue({ items: songs("A B") });
  void w.engine.play();
  await w.until(() => w.a.plays === 1);
  void w.engine.pause();
  await w.run(1000);
  assert.equal(w.engine.playbackState, PS.paused);
  w.silent();
});

test("a skip to a broken song: one error, and the promise still resolves", async () => {
  const w = await playing();
  const err = { errorCode: "NETWORK_ERROR" };
  w.failLoad = (i) => (i.title === "C" ? err : null);
  let done = false;
  void w.engine.changeToMediaAtIndex(2).then(() => {
    assert.equal(w.errors.length, 1); // reported before it resolves
    done = true;
  });
  await w.run(1000);
  assert.ok(done);
  assert.equal(w.errors[0].error, err);
  assert.equal(w.errors[0].song, "C");
  w.silent();
});

test("playback breaks: raw error, the place is kept, play() reloads there", async () => {
  const w = await playing();
  await w.run(9000);
  const err = new Error("loadSegmentError");
  w.a.stop();
  w.a.fire({ type: "error", error: err });
  assert.equal(w.errors[0].error, err);
  assert.equal(w.engine.playbackState, PS.paused);
  const t = w.engine.currentPlaybackTime;
  assert.ok(t > 9);
  void w.engine.play();
  await w.run(1000);
  assert.ok(w.engine.currentPlaybackTime >= t);
  w.settled();
});

test("the prepared song breaks: dropped and loaded again later", async () => {
  const w = await playing({}, songs("A B", 200));
  await w.run(4000);
  w.b.fire({ type: "error", error: new Error("x") });
  assert.equal(w.b.item, null);
  assert.deepEqual(w.errors, []);
  w.settled();
  await w.run(12_000);
  assert.deepEqual(w.b.loads, ["B", "B"]);
});

test("the old song breaking during a crossfade doesn't disturb the new one", async () => {
  for (const e of [{ type: "error", error: 1 }, { type: "interrupted" }, { type: "ended" }, { type: "waiting" }] as SongPlayerEvent[]) {
    const w = await playing({ crossfade: 6 });
    await w.until(() => w.now === "B");
    await w.run(1000);
    w.a.fire(e);
    await w.run(6000);
    assert.equal(w.now, "B");
    assert.deepEqual(w.errors, []);
    w.settled();
  }
});

test("waiting and playing again; the end timing follows the real position", async () => {
  const w = await playing();
  w.a.stall();
  assert.equal(w.engine.playbackState, PS.waiting);
  await w.run(20_000);
  assert.equal(w.now, "A");
  w.a.unstall();
  assert.ok(w.engine.isPlaying);
  await w.until(() => w.now === "B");
  assert.ok(w.a.duration() - w.a.time() < 0.02);
});

test("the new song stalls in the middle of a crossfade", async () => {
  const w = await playing({ crossfade: 6 });
  await w.until(() => w.now === "B");
  await w.run(1000);
  w.b.stall();
  assert.equal(w.engine.playbackState, PS.waiting);
  await w.run(8000);
  w.b.unstall();
  await w.run(100);
  w.settled();
});

test("interrupted: resumes once, a second time within 5 s it stays paused", async () => {
  const w = await playing();
  w.a.interrupt();
  await w.run(500);
  w.settled();
  await w.run(1000);
  w.a.interrupt();
  await w.run(1000);
  assert.equal(w.engine.playbackState, PS.paused);
  w.silent();
  void w.engine.play();
  await w.run(500);
  w.settled();
  await w.run(6000);
  w.a.interrupt();
  await w.run(500);
  w.settled();
});

test("the next player is told to play but never moves: loading shows, then it plays", async () => {
  const w = await playing();
  await w.untilLeft(1);
  w.playMs = 2000;
  await w.until(() => w.ended.length === 1);
  await w.run(200);
  assert.ok(w.engine.isPlaying); // a short wait isn't shown
  await w.run(200);
  assert.equal(w.engine.playbackState, PS.loading);
  assert.equal(w.now, "B");
  await w.run(4000);
  w.settled();
});

test("stop()", async () => {
  const w = await playing();
  await w.run(4000);
  await w.engine.stop();
  assert.equal(w.engine.playbackState, PS.stopped);
  await w.run(300);
  w.silent();
  assert.equal(w.engine.currentPlaybackTime, 0);
  assert.equal(w.clock.engineTimers(), 0);
  void w.engine.play();
  await w.run(1000);
  w.settled();
});

test("adding to an empty queue shows the song without starting", async () => {
  const w = new World();
  await w.engine.play();
  await w.engine.skipToNextItem();
  await w.engine.seekToTime(5);
  assert.deepEqual(w.events, []);
  await w.engine.playLater({ items: songs("A B") });
  assert.equal(w.now, "A");
  assert.equal(w.engine.isPlaying, false);
});

test("listeners may act on the engine, and a broken one harms nothing", async () => {
  const w = new World({ crossfade: 5 });
  w.engine.addEventListener("nowPlayingItemDidChange", () => {
    throw new Error("broken listener");
  });
  let skipped = false;
  const skipB = () => {
    if (w.now === "B" && !skipped) {
      skipped = true;
      void w.engine.skipToNextItem();
    }
  };
  w.engine.addEventListener("nowPlayingItemDidChange", skipB);
  await w.engine.setQueue({ items: songs("A B C D") });
  void w.engine.play();
  await w.until(() => w.now === "C");
  await w.run(1000);
  w.settled();
  const pauseOnD = () => w.now === "D" && void w.engine.pause();
  w.engine.addEventListener("nowPlayingItemDidChange", pauseOnD);
  await w.engine.skipToNextItem();
  await w.run(1000);
  assert.equal(w.engine.playbackState, PS.paused);
  w.silent();
  w.engine.removeEventListener("nowPlayingItemDidChange", pauseOnD);
});

test("random actions: afterwards exactly the right song plays", async () => {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const int = (n: number) => Math.floor(rnd() * n);
  const pick = <T>(l: T[]) => l[int(l.length)];
  let made = 0;
  const some = (n: number) => Array.from({ length: n }, () => song(`s${made++}`, 4 + int(60)));

  for (let round = 0; round < 60; round++) {
    const w = new World({ crossfade: pick([0, 0, 3, 8]), smoothSkip: rnd() < 0.7, trimSilence: rnd() < 0.5, speed: pick([1, 1, 1.5, 0.75]) });
    const e = w.engine;
    let calm = false;
    w.playMs = pick([5, 10, 50, 500]);
    w.lax = rnd() < 0.5;
    w.loadMs = () => (calm ? 200 : pick([0, 50, 400, 3000]));
    w.failLoad = () => (!calm && rnd() < 0.08 ? new Error("load") : null);
    w.failPlay = () => (!calm && rnd() < 0.05 ? new Error("play") : null);
    const trail: string[] = [];
    const actions: [string, () => unknown][] = [
      ["next", () => e.skipToNextItem()],
      ["next", () => e.skipToNextItem()],
      ["prev", () => e.skipToPreviousItem()],
      ["jump", () => e.changeToMediaAtIndex(int(e.queue.length + 1))],
      ["play", () => e.play()],
      ["play", () => e.play()],
      ["pause", () => e.pause()],
      ["seek", () => e.seekToTime(rnd() * 70)],
      ["seek end", () => e.seekToTime(e.currentPlaybackDuration - rnd() * 4)],
      ["setQueue", () => e.setQueue({ items: some(1 + int(6)), startWith: int(6), startPlaying: rnd() < 0.5 })],
      ["playNext", () => e.playNext({ items: some(1 + int(2)) })],
      ["playLater", () => e.playLater({ items: some(1 + int(3)) })],
      ["remove", () => e.removeAt([int(e.queue.length), int(e.queue.length)])],
      ["move", () => e.move(int(e.queue.length), int(e.queue.length + 1))],
      ["repeat", () => (e.repeatMode = int(3))],
      ["hold", () => (w.set.holdAtEnd = rnd() < 0.3)],
      ["loudness", () => (w.mixer.loudness = pick([null, -20, -80]))],
      ["stop", () => rnd() < 0.3 && e.stop()],
      ["stall", () => w.live.playing() && (rnd() < 0.5 ? w.live.interrupt() : w.live.stall())],
      ["unstall", () => e.playbackState === PS.waiting && w.live.unstall()],
      ["error", () => rnd() < 0.3 && pick([w.a, w.b]).fire({ type: "error", error: new Error("random") })],
    ];
    const waits: Promise<unknown>[] = [];
    try {
      waits.push(e.setQueue({ items: some(5), startPlaying: true }));
      for (let i = 0; i < 100; i++) {
        const [name, act] = pick(actions);
        trail.push(`${name}@${Math.round(w.clock.t)}`);
        waits.push(Promise.resolve(act()));
        await w.run(pick([0, 0, 5, 30, 150, 400, 2000, 9000]));
      }
      calm = true;
      if (e.playbackState === PS.waiting) w.live.unstall();
      w.playMs = 10;
      await w.run(5000);
      assert.notEqual(e.playbackState, PS.loading, "stuck loading");
      assert.notEqual(e.playbackState, PS.ended, "stuck between songs");
      if (e.isPlaying) assert.ok(w.live.playing() && w.live.item === e.nowPlayingItem);
      else if (e.playbackState !== PS.waiting) w.silent();
      // Whatever happened before: this plays, and only this.
      w.set.holdAtEnd = false;
      e.repeatMode = RepeatMode.none;
      await e.playLater({ items: [song("last one", 300), song("after", 300)] });
      const at = e.queue.length - 2;
      waits.push(e.changeToMediaAtIndex(at));
      await w.run(1500);
      assert.equal(w.now, "last one");
      w.settled();
      await w.run(5000);
      assert.equal(w.other.item?.title, "after");
      await e.pause();
      await w.run(500);
      w.silent();
      assert.equal(w.clock.engineTimers(), 0);
      const all = await Promise.race([Promise.all(waits).then(() => true), flush().then(flush).then(() => false)]);
      assert.ok(all, "a call never resolved");
    } catch (err) {
      console.error(`round ${round}:`, trail.slice(-25).join(" "), JSON.stringify(e.debug()));
      throw err;
    }
  }
});

// ---------------------------------------------------------------------------
// Crossfades that follow the music
// ---------------------------------------------------------------------------

test("a song that fades out by itself is mixed early, once", async () => {
  const w = await playing({ crossfade: 4 }, songs("A B C", 100));
  await w.untilLeft(13);
  assert.equal(w.now, "A");
  w.mixer.loudness = -36;
  await w.run(1000);
  assert.equal(w.now, "A"); // not at the first quiet moment
  await w.run(800);
  assert.equal(w.now, "B");
  assert.equal((w.engine.debug().lastChange as { seconds: number }).seconds, 4);
  w.mixer.loudness = -20;
  await w.run(5000);
  w.settled();
  assert.deepEqual(w.heard, ["A", "B"]);
});

test("a short or slight drop, or one too far from the end, changes nothing", async () => {
  const w = await playing({ crossfade: 4 }, songs("A B C", 100));
  await w.untilLeft(20);
  w.mixer.loudness = -40; // a quiet bridge, too early to be the end
  await w.run(4000);
  assert.equal(w.now, "A");
  w.mixer.loudness = -20;
  await w.run(3000);
  w.mixer.loudness = -40;
  await w.run(700);
  w.mixer.loudness = -28;
  await w.untilLeft(4.5);
  assert.equal(w.now, "A");
  await w.run(1000);
  assert.equal(w.now, "B");
});

test("a quiet ending doesn't cut a gapless song short", async () => {
  const w = await playing({ crossfade: 0 }, songs("A B", 100));
  await w.untilLeft(10);
  w.mixer.loudness = -45;
  await w.untilLeft(0.5);
  assert.equal(w.now, "A");
});

test("silence at the start is skipped only when songs overlap", async () => {
  for (const crossfade of [0, 4]) {
    const w = new World({ crossfade });
    const asked: (boolean | undefined)[] = [];
    for (const p of [w.a, w.b]) {
      const load = p.load.bind(p);
      p.load = (item, at, opts) => (asked.push(opts?.skipSilence), load(item, at));
    }
    await w.engine.setQueue({ items: songs("A B"), startPlaying: false });
    void w.engine.play();
    await w.run(8000);
    assert.deepEqual(asked, [false, crossfade > 0]);
  }
});
