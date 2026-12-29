/**
 * Synced lyrics, Apple Music / Cider style:
 *  - a smooth clock (MusicKit only reports whole seconds), so words fill in
 *    continuously instead of jumping once a second;
 *  - lines glide with a spring-like ease, the ones below the current line
 *    following a beat later (no native scrolling, so it never stutters);
 *  - word-timed lyrics fill syllable by syllable, line-timed lyrics light up
 *    the whole line;
 *  - "• • •" during intros and instrumental breaks.
 * Romanized and translated lines (from Apple) can be shown under each line.
 * Click a line to jump to it. Scrolling yourself pauses auto-scroll for 3s.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { getLyrics } from "../musickit/lyrics";
import { SmoothClock } from "../lib/clock";
import { activeLineIndex, type LyricLine, type LyricWord, type Lyrics } from "../lib/lyrics-parse";
import { activeMediaElement } from "../state/output";
import { clockSample, nowPlayingResource, playerStore, seek } from "../state/player";
import { useStoreSelector } from "../state/store";
import { toggleLyrics, toggleLyricsExtra, uiStore } from "../state/ui";
import { Close } from "./icons";

/** Lyrics land very slightly early so the highlight never feels late. */
const LEAD = 0.08;
/** Breaks at least this long get the "• • •" indicator. */
const GAP = 4.5;

type State = { status: "idle" | "loading" | "none" | "ok"; lyrics?: Lyrics; songId?: string };

export function useNowPlayingLyrics(): State {
  const nowPlaying = useStoreSelector(playerStore, (s) => s.nowPlaying);
  const id = nowPlaying?.id;
  const [state, setState] = useState<State>({ status: "idle" });
  useEffect(() => {
    if (!id) {
      setState({ status: "idle" });
      return;
    }
    let alive = true;
    setState({ status: "loading", songId: id });
    const track = nowPlayingResource();
    if (!track) return;
    void getLyrics(track)
      .then((lyrics) => alive && setState(lyrics ? { status: "ok", lyrics, songId: id } : { status: "none", songId: id }))
      .catch(() => alive && setState({ status: "none", songId: id }));
    return () => {
      alive = false;
    };
  }, [id]);
  return state;
}

// --- display model ------------------------------------------------------------------

type Item = LyricLine & { dots?: boolean };

/** Lines plus "• • •" items for the intro and long instrumental breaks. */
function withBreaks(lines: LyricLine[]): Item[] {
  const out: Item[] = [];
  if (lines.length && lines[0].start >= GAP) out.push({ start: 0.6, end: lines[0].start, text: "", dots: true });
  lines.forEach((l, i) => {
    out.push(l);
    const next = lines[i + 1];
    if (next && next.start - l.end >= GAP) out.push({ start: l.end, end: next.start, text: "", dots: true });
  });
  return out;
}

/** Syllables that belong to one word stay together (Apple splits "hesi|tates"). */
function wordGroups(words: LyricWord[]): { words: LyricWord[]; space: boolean }[] {
  const groups: { words: LyricWord[]; space: boolean }[] = [];
  let cur: LyricWord[] = [];
  for (const w of words) {
    cur.push(w);
    if (/\s$/.test(w.text)) {
      groups.push({ words: cur, space: true });
      cur = [];
    }
  }
  if (cur.length) groups.push({ words: cur, space: false });
  return groups;
}

function fill(el: HTMLElement, t: number): void {
  const s = Number(el.dataset.s);
  const e = Number(el.dataset.e);
  const p = e > s ? Math.min(1, Math.max(0, (t - s) / (e - s))) : t >= s ? 1 : 0;
  el.style.setProperty("--p", `${(-20 + p * 140).toFixed(2)}%`);
}

/** The line in Latin letters and/or translated, under the original. */
function Extras({ line, roman, translation }: { line: LyricLine; roman: boolean; translation: boolean }) {
  return (
    <>
      {roman && line.roman && <span className="lyric-sub">{line.roman}</span>}
      {translation && line.translation && (
        <span className="lyric-sub translated" lang="en">
          {line.translation}
        </span>
      )}
    </>
  );
}

/** Switches for the extra lines; only the ones this song has. */
export function LyricsExtras({ lyrics }: { lyrics?: Lyrics }) {
  const { roman, translation } = useStoreSelector(uiStore, (s) => ({ roman: s.lyricsRoman, translation: s.lyricsTranslation }));
  const has = useMemo(() => ({ roman: !!lyrics?.lines.some((l) => l.roman), translation: !!lyrics?.lines.some((l) => l.translation) }), [lyrics]);
  if (!has.roman && !has.translation) return null;
  return (
    <div className="lyrics-extras">
      {has.roman && (
        <button className={`lyrics-extra ${roman ? "on" : ""}`} aria-pressed={roman} title="Show the lyrics in Latin letters" onClick={() => toggleLyricsExtra("lyricsRoman")}>
          Romanized
        </button>
      )}
      {has.translation && (
        <button className={`lyrics-extra ${translation ? "on" : ""}`} aria-pressed={translation} title="Show Apple's English translation" onClick={() => toggleLyricsExtra("lyricsTranslation")}>
          Translation
        </button>
      )}
    </div>
  );
}

// --- view ---------------------------------------------------------------------------

export function LyricsView({ big, state }: { big?: boolean; state: State }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const { roman, translation } = useStoreSelector(uiStore, (s) => ({ roman: s.lyricsRoman, translation: s.lyricsTranslation }));
  const lyrics = state.lyrics;
  const synced = !!lyrics && lyrics.sync !== "none";
  const items = useMemo(() => (lyrics && synced ? withBreaks(lyrics.lines) : []), [lyrics, synced]);

  // Scroll position, owned by the animation loop (not React state).
  const scroll = useRef({ y: 0, userAt: 0, offsets: [] as number[], height: 0, end: 0, idx: -2, returning: false });
  // Clicked a line: show that line right away and hold it while the player
  // seeks (buffering takes a moment and the reported time wobbles meanwhile).
  const jumpRef = useRef<{ t: number; until: number } | null>(null);
  const jump = (t: number, lineStart = t) => {
    jumpRef.current = { t: lineStart + 0.02, until: performance.now() + 6000 };
    scroll.current.userAt = 0;
    void seek(t);
  };

  useEffect(() => {
    const vp = viewportRef.current;
    if (!lyrics || !synced || !vp) return;
    const s = scroll.current;
    s.idx = -2;
    s.userAt = 0;
    let els: HTMLElement[] = [...vp.querySelectorAll<HTMLElement>(".lyric-line")];
    const anchor = () => s.height * (big ? 0.3 : 0.2);

    // Each line is moved by its own spring (position + velocity). Unlike CSS
    // transitions, a spring keeps its momentum when the next line arrives
    // before the last move finished, so fast lyrics glide instead of hitching.
    let pos: number[] = [];
    let vel: number[] = [];
    let tgt: number[] = [];
    let pend: ({ at: number; v: number } | null)[] = [];
    const reset = () => {
      pos = els.map(() => -s.y);
      vel = els.map(() => 0);
      tgt = els.map(() => -s.y);
      pend = els.map(() => null);
    };
    const write = (i: number) => {
      // The `translate` property, not `transform`: the current-line `scale`
      // would otherwise scale the scroll offset too, and lines drifted apart
      // (overlapping) more and more as the song went on.
      els[i].style.translate = `0 ${pos[i].toFixed(2)}px`;
    };

    const measure = () => {
      els = [...vp.querySelectorAll<HTMLElement>(".lyric-line")];
      s.height = vp.clientHeight;
      s.offsets = els.map((el) => el.offsetTop);
      // Bottom of the last block (the credits / source footer).
      const last = els[els.length - 1];
      s.end = last ? last.offsetTop + last.offsetHeight : 0;
      if (pos.length !== els.length) reset();
    };

    /** Scroll to y. Animated moves start line by line from `from` downward (Apple's ripple). */
    const apply = (y: number, animate: boolean, from = 0) => {
      s.y = y;
      vp.classList.toggle("at-top", y <= 0.5);
      const now = performance.now();
      els.forEach((_el, i) => {
        if (!animate) {
          pos[i] = tgt[i] = -y;
          vel[i] = 0;
          pend[i] = null;
          write(i);
          return;
        }
        const delay = i < from - 1 ? 0 : Math.min(260, Math.max(0, i - from + 1) * 34);
        if (delay === 0) {
          tgt[i] = -y;
          pend[i] = null;
        } else pend[i] = { at: now + delay, v: -y };
      });
    };

    // Spring tuning: settles in ~0.6s with the faintest overshoot.
    const W = 9.5; // natural frequency (rad/s)
    const Z = 0.86; // damping ratio
    let lastStep = performance.now();
    const stepSprings = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastStep) / 1000));
      lastStep = now;
      if (!dt) return;
      for (let i = 0; i < els.length; i++) {
        const p = pend[i];
        if (p && now >= p.at) {
          tgt[i] = p.v;
          pend[i] = null;
        }
        const d = pos[i] - tgt[i];
        if (Math.abs(d) < 0.05 && Math.abs(vel[i]) < 0.05) {
          if (d !== 0) {
            pos[i] = tgt[i];
            vel[i] = 0;
            write(i);
          }
          continue;
        }
        // Semi-implicit Euler, in two half steps for stability on slow frames.
        for (let k = 0; k < 2; k++) {
          const h = dt / 2;
          vel[i] += (-W * W * (pos[i] - tgt[i]) - 2 * Z * W * vel[i]) * h;
          pos[i] += vel[i] * h;
        }
        write(i);
      }
    };

    // The list never sits below the top (no gap above the first line). The
    // panel's top edge fades lines out as they scroll away (CSS mask); while
    // the list is at the very top there's nothing above to fade, so the fade
    // is switched off ("at-top") and the first line is fully visible.
    const minY = () => 0;
    const targetFor = (idx: number) => Math.max(minY(), (s.offsets[Math.max(0, idx)] ?? 0) - anchor());
    // Scrolling stops once the credits' bottom edge reaches the bottom of the
    // panel (a little padding below), but never above where the song itself
    // has scrolled to, so a wheel tick near the end doesn't yank it back.
    const maxY = () => Math.max(0, s.end - s.height + 24, targetFor(s.idx));

    for (const el of els) el.style.transition = "color .4s, opacity .4s, background-color .2s, scale .55s cubic-bezier(0.22, 0.8, 0.26, 1)";
    measure();
    apply(targetFor(-1), false);

    const ro = new ResizeObserver(() => {
      measure();
      if (performance.now() - s.userAt > 3000) apply(targetFor(s.idx), false);
    });
    ro.observe(vp);

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      s.userAt = performance.now();
      s.returning = false;
      const y = Math.min(maxY(), Math.max(minY(), s.y + e.deltaY));
      apply(y, false);
    };
    vp.addEventListener("wheel", onWheel, { passive: false });

    const clock = new SmoothClock();
    let raf = 0;
    let fills: HTMLElement[] = [];
    let groups: HTMLElement[] = [];

    const loop = () => {
      let t = 0;
      try {
        const c = clockSample();
        const el = c.precise === undefined ? activeMediaElement() : null;
        const precise = c.precise ?? (el && !el.paused ? el.currentTime : undefined);
        t = clock.sample(c.reported, c.playing, performance.now(), precise) + LEAD;
      } catch {
        /* MusicKit not ready */
      }
      const now = performance.now();
      const j = jumpRef.current;
      if (j) {
        // Hand back to the clock once it has actually reached the clicked line.
        if ((t >= j.t - 0.1 && t - j.t < 2) || now > j.until) jumpRef.current = null;
        else t = j.t;
      }
      const idx = activeLineIndex(items, t);
      const userIdle = now - s.userAt > 3000;
      if (idx !== s.idx) {
        const prev = s.idx;
        s.idx = idx;
        setActive(idx);
        const line = vp.querySelector<HTMLElement>(`[data-line="${idx}"]`);
        fills = line ? [...line.querySelectorAll<HTMLElement>(".lw, .dot")] : [];
        groups = line ? [...line.querySelectorAll<HTMLElement>(".lwg")] : [];
        // Normal progress and clicked lines glide; a far jump (seek bar) snaps.
        const smooth = prev >= -1 && (Math.abs(idx - prev) <= 3 || !!j);
        if (userIdle) apply(targetFor(idx), smooth, idx);
        s.returning = false;
      } else if (userIdle && !s.returning && Math.abs(s.y - targetFor(idx)) > 1) {
        s.returning = true; // after the user scrolled away, glide back
        apply(targetFor(idx), true, idx);
      }
      stepSprings(now);
      for (const el of fills) fill(el, t);
      for (const g of groups) g.classList.toggle("sung", t >= Number(g.dataset.s));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      vp.removeEventListener("wheel", onWheel);
    };
  }, [lyrics, synced, items, big, roman, translation]); // (the extra lines change every height)

  useEffect(() => setActive(-1), [lyrics]);

  if (state.status === "idle") return <div className="lyrics-empty">Play a song to see its lyrics.</div>;
  if (state.status === "loading") return <div className="lyrics-empty">Looking for lyrics…</div>;
  if (state.status === "none" || !lyrics) return <div className="lyrics-empty">No lyrics found for this song.</div>;

  if (!synced) {
    return (
      <div className={`lyrics plain at-top ${big ? "big" : ""}`} onScroll={(e) => e.currentTarget.classList.toggle("at-top", e.currentTarget.scrollTop <= 0)}>
        <div className="lyrics-list">
          {lyrics.lines.map((line, i) => (
            <div key={i} className="lyric-line">
              {line.text || " "}
              <Extras line={line} roman={roman} translation={translation} />
            </div>
          ))}
          <LyricsFooter lyrics={lyrics} />
        </div>
      </div>
    );
  }

  return (
    <div className={`lyrics synced ${lyrics.sync} ${big ? "big" : ""}`} ref={viewportRef}>
      <div className="lyrics-list">
        {items.map((line, i) => {
          const cls = i < active ? "past" : i === active ? "active" : "future";
          if (line.dots) {
            const d = (line.end - line.start) / 3;
            return (
              <div key={i} data-line={i} className={`lyric-line dots ${cls}`} onClick={() => jump(Math.max(0, line.start))}>
                {[0, 1, 2].map((k) => (
                  <span key={k} className="dot" data-s={line.start + k * d} data-e={line.start + (k + 1) * d} />
                ))}
              </div>
            );
          }
          return (
            <div key={i} data-line={i} className={`lyric-line ${cls}`} onClick={() => jump(Math.max(0, line.start - 0.05), line.start)}>
              {line.words?.length
                ? wordGroups(line.words).map((g, j) => (
                    <Fragment key={j}>
                      <span className={`lwg ${g.words.some((w) => w.bg) ? "bg" : ""}`} data-s={g.words[0].start}>
                        {g.words.map((w, k) => (
                          <span key={k} className="lw" data-s={w.start} data-e={w.end}>
                            {w.text.trimEnd()}
                          </span>
                        ))}
                      </span>
                      {g.space ? " " : ""}
                    </Fragment>
                  ))
                : line.text}
              <Extras line={line} roman={roman} translation={translation} />
            </div>
          );
        })}
        <LyricsFooter lyrics={lyrics} synced />
      </div>
    </div>
  );
}

/** Right-side panel (alternative to the queue). */
export function LyricsPanel() {
  const state = useNowPlayingLyrics();
  return (
    <aside className="queue lyrics-panel">
      <div className="queue-toolbar">
        <h3 className="lyrics-title">Lyrics</h3>
        {state.lyrics && (
          <span className="lyrics-badge" title={`${state.lyrics.sync === "word" ? "Word-by-word" : state.lyrics.sync === "line" ? "Line-by-line" : "Unsynced"} lyrics from ${state.lyrics.source}`}>
            {state.lyrics.source}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button className="icon-btn" onClick={() => toggleLyrics(false)} aria-label="Close lyrics" title="Close">
          <Close size={15} />
        </button>
      </div>
      <LyricsExtras lyrics={state.lyrics} />
      <LyricsView state={state} />
    </aside>
  );
}

/** After the last line: songwriter credits (like Apple Music and Cider), then the source. */
function LyricsFooter({ lyrics, synced }: { lyrics: Lyrics; synced?: boolean }) {
  return (
    <div className={`${synced ? "lyric-line " : ""}lyrics-source`}>
      {!!lyrics.writers?.length && (
        <div className="lyrics-credits">
          <div className="lyrics-credits-label">Written by:</div>
          <div>{lyrics.writers.join(", ")}</div>
        </div>
      )}
      <div>Lyrics from {lyrics.source}</div>
    </div>
  );
}
