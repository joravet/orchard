/**
 * Playlist cleanup review: songs you can't play, songs that are in a
 * playlist more than once, and songs you skip or never play. Nothing is
 * chosen for you, and nothing changes until you press Apply.
 */
import { useEffect, useMemo, useState } from "react";
import { applyChanges, countSpotsLeft, findIssues, type Change, type Issues, type Spot } from "../lib/cleanup";
import { catalogIdOf } from "../lib/ids";
import { formatTime } from "../lib/queue";
import type { Resource } from "../musickit/types";
import { clearIgnored, findReplacement, ignoredCount, ignoreIssue, markCleanupSeen, visibleIssues } from "../state/cleanup";
import { countingSince, songCount, unplayedIn, unplayedSongsFrom } from "../state/plays";
import { readCache, revalidate } from "../state/collections";
import { cleanPlaylist, undoReorder } from "../state/membership";
import { notify } from "../state/player";
import { Artwork } from "./Artwork";
import { openModal } from "./Modal";

/** Rows drawn per section; the rest show up as you deal with these. */
const MAX_ROWS = 100;
const nf = new Intl.NumberFormat();
const songs = (n: number) => `${nf.format(n)} song${n === 1 ? "" : "s"}`;
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function openCleanup(playlist: Resource): void {
  openModal({ title: `Clean up “${playlist.attributes?.name ?? "playlist"}”`, body: <CleanupReview id={playlist.id} name={playlist.attributes?.name ?? "the playlist"} /> });
}

type Result = { text: string; warning?: string | null; undo: boolean };

function CleanupReview({ id, name }: { id: string; name: string }) {
  const [tracks, setTracks] = useState<Resource[] | null>(null);
  const [choices, setChoices] = useState<Map<number, Change>>(new Map());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [showUnplayed, setShowUnplayed] = useState(false);
  const [version, setVersion] = useState(0); // bumps when something is ignored

  const load = async () => {
    try {
      const c = (await readCache("playlist", id)) ?? (await revalidate("playlist", id));
      setTracks(c.tracks);
      setChoices(new Map());
    } catch (err) {
      setError(`Couldn't load this playlist (${errText(err)}). Close this and try again.`);
    }
  };
  useEffect(() => {
    void load();
    markCleanupSeen(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const all = useMemo(() => (tracks ? findIssues(tracks, songCount) : null), [tracks]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const issues: Issues | null = useMemo(() => all && visibleIssues(id, all), [all, id, version]);
  const quiet = useMemo(() => (tracks ? unplayedIn(tracks) : []), [tracks]);
  const present = useMemo(() => new Set((tracks ?? []).map(catalogIdOf).filter(Boolean)), [tracks]);
  if (!tracks || !issues) return <p className="modal-text">{error || "Checking…"}</p>;

  const choose = (index: number, change: Change | null) =>
    setChoices((c) => {
      const next = new Map(c);
      if (change) next.set(index, change);
      else next.delete(index);
      return next;
    });
  /** "Keep" keeps every song under that key, even one marked for removal in another section. */
  const ignore = (key: string) => {
    ignoreIssue(id, key);
    const spots = [...issues.unavailable, ...issues.skipped].filter((x) => x.key === key).map((x) => x.spot);
    spots.push(...issues.dupes.filter((d) => d.key === key).flatMap((d) => d.spots));
    spots.forEach((s) => choose(s.index, null));
    setVersion((v) => v + 1);
  };

  const removing = [...choices.values()].filter((c) => "remove" in c).length;
  const replacing = choices.size - removing;
  const summary = [removing && `remove ${songs(removing)}`, replacing && `replace ${songs(replacing)}`].filter(Boolean).join(" and ");

  const apply = async () => {
    setBusy("Saving to Apple Music…");
    setError("");
    setResult(null);
    try {
      const warning = await cleanPlaylist(id, tracks, choices);
      const text = `${[removing && `Removed ${songs(removing)}`, replacing && `${removing ? "replaced" : "Replaced"} ${songs(replacing)}`].filter(Boolean).join(", ")}. “${name}” now has ${songs(applyChanges(tracks, choices).length)}.`;
      setResult({ text, warning, undo: true });
      notify(warning ?? text, warning ? 9000 : 4000);
    } catch (err) {
      setError(errText(err));
      notify(`Couldn't clean up “${name}”: ${errText(err)}`, 8000);
    }
    await load();
    setBusy("");
  };
  const undo = async () => {
    setBusy("Putting it back…");
    setError("");
    try {
      const ok = await undoReorder(id);
      setResult({ text: ok ? `“${name}” is back as it was.` : "There's nothing left to undo.", undo: false });
    } catch (err) {
      setError(errText(err));
    }
    await load();
    setBusy("");
  };

  const { unavailable, dupes, skipped } = issues;
  const removeButton = (index: number) => {
    const c = choices.get(index);
    const on = !!c && "remove" in c;
    return (
      <button className={`btn small-btn ${on ? "btn-danger" : ""}`} disabled={!!busy} aria-pressed={on} onClick={() => choose(index, on ? null : { remove: true })}>
        {on ? "Will remove" : "Remove"}
      </button>
    );
  };
  const date = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  /** Songs chosen as a replacement in another row: using one twice would make a new duplicate. */
  const takenBy = (index: number) => new Set([...choices].flatMap(([i, c]) => (i !== index && "replace" in c ? [catalogIdOf(c.replace)] : [])));
  const same = dupes.filter((d) => d.kind === "same");
  const similar = dupes.filter((d) => d.kind === "similar");
  const hidden = ignoredCount(id);
  const row = (s: Spot, extra?: React.ReactNode) => <SongRow key={s.index} spot={s} change={choices.get(s.index)} extra={extra} />;
  const dupeGroup = (d: (typeof dupes)[number]) => (
    <div className="cleanup-group" key={d.key}>
      {d.spots.map((s) => {
        const on = choices.has(s.index);
        const last = !on && countSpotsLeft(d, choices) <= 1;
        return row(
          s,
          <button
            className={`btn small-btn ${on ? "btn-danger" : ""}`}
            disabled={last || !!busy}
            aria-pressed={on}
            title={last ? "One copy stays in the playlist" : undefined}
            onClick={() => choose(s.index, on ? null : { remove: true })}
          >
            {on ? "Will remove" : "Remove"}
          </button>
        );
      })}
      <button className="link cleanup-keep" disabled={!!busy} onClick={() => ignore(d.key)}>
        Keep all and don't mention again
      </button>
    </div>
  );
  const more = (n: number) => n > MAX_ROWS && <p className="muted small">And {nf.format(n - MAX_ROWS)} more, shown once these are dealt with.</p>;

  return (
    <div className="cleanup" aria-busy={!!busy}>
      <p className="modal-text">Nothing changes until you choose what to do and press Apply. Removed songs stay in your library.</p>
      {result && (
        <div className={`cleanup-note ${result.warning ? "warn" : ""}`} role="status">
          <span>
            {result.text} {result.warning}
          </span>
          {result.undo && (
            <button className="btn small-btn" onClick={() => void undo()} disabled={!!busy}>
              Undo
            </button>
          )}
        </div>
      )}
      {error && (
        <div className="cleanup-note warn" role="alert">
          {error}
        </div>
      )}

      {!unavailable.length && !dupes.length && !skipped.length && <div className="empty">Nothing to clean up here.</div>}

      {unavailable.length > 0 && (
        <section>
          <h4>Unavailable ({nf.format(unavailable.length)})</h4>
          <p className="muted small">Apple has taken these down, or they aren't offered in your region.</p>
          {unavailable.slice(0, MAX_ROWS).map((u) => (
            <div className="cleanup-group" key={`${u.key}@${u.spot.index}`}>
              {row(u.spot, removeButton(u.spot.index))}
              {u.elsewhere ? (
                <p className="cleanup-sub muted small">A copy that plays is already in this playlist, at number {nf.format(u.elsewhere.index + 1)}.</p>
              ) : (
                <Replacement gone={u.spot.track} present={present} taken={takenBy(u.spot.index)} change={choices.get(u.spot.index)} busy={!!busy} onChoose={(c) => choose(u.spot.index, c)} />
              )}
              <button className="link cleanup-keep" disabled={!!busy} onClick={() => ignore(u.key)}>
                Keep and don't mention again
              </button>
            </div>
          ))}
          {more(unavailable.length)}
        </section>
      )}
      {same.length > 0 && (
        <section>
          <h4>In here more than once ({nf.format(same.length)})</h4>
          {same.slice(0, MAX_ROWS).map(dupeGroup)}
          {more(same.length)}
        </section>
      )}
      {similar.length > 0 && (
        <section>
          <h4>Probably the same song ({nf.format(similar.length)})</h4>
          <p className="muted small">Same title, artist and length, from different releases.</p>
          {similar.slice(0, MAX_ROWS).map(dupeGroup)}
          {more(similar.length)}
        </section>
      )}
      {skipped.length > 0 && (
        <section>
          <h4>Often skipped ({nf.format(skipped.length)})</h4>
          <p className="muted small">You pressed Next in the first half of these almost every time they came up. Counted in Orchard only, since {date(countingSince())}.</p>
          {skipped.slice(0, MAX_ROWS).map((x) => (
            <div className="cleanup-group" key={`${x.key}@${x.spot.index}`}>
              {row(x.spot, removeButton(x.spot.index))}
              <p className="cleanup-sub muted small">
                Skipped {nf.format(x.count.skips)} times, {x.count.plays ? `played ${x.count.plays === 1 ? "once" : `${nf.format(x.count.plays)} times`}` : "never played through"}.
              </p>
              <button className="link cleanup-keep" disabled={!!busy} onClick={() => ignore(x.key)}>
                Keep and don't mention again
              </button>
            </div>
          ))}
          {more(skipped.length)}
        </section>
      )}
      <section>
        <h4>Not played lately</h4>
        {Date.now() < unplayedSongsFrom() ? (
          <p className="muted small">
            Orchard started counting on {date(countingSince())}. From {date(unplayedSongsFrom())}, songs you haven't played since then can be listed here.
          </p>
        ) : quiet.length === 0 ? (
          <p className="muted small">Everything here has been played since {date(countingSince())}.</p>
        ) : (
          <>
            <p className="muted small">
              {songs(quiet.length)} not played since {date(countingSince())}, oldest in your library first. Plays on other devices count when Apple's Recently Played showed them, so a few may be missing.{" "}
              <button className="link accent" onClick={() => setShowUnplayed((v) => !v)}>
                {showUnplayed ? "Hide" : "Show them"}
              </button>
            </p>
            {showUnplayed && quiet.slice(0, MAX_ROWS).map((s) => <div key={s.index}>{row(s, removeButton(s.index))}</div>)}
            {showUnplayed && more(quiet.length)}
          </>
        )}
      </section>
      {hidden > 0 && (
        <button
          className="link cleanup-keep"
          disabled={!!busy}
          onClick={() => {
            clearIgnored(id);
            setVersion((v) => v + 1);
          }}
        >
          Show the {nf.format(hidden)} you chose to keep
        </button>
      )}

      {(choices.size > 0 || busy) && (
        <div className="cleanup-foot">
          <span className="muted small">{busy || `Will ${summary}.`}</span>
          <button className="btn" onClick={() => setChoices(new Map())} disabled={!!busy}>
            Clear choices
          </button>
          <button className="btn btn-primary" onClick={() => void apply()} disabled={!!busy || !choices.size}>
            Apply
          </button>
        </div>
      )}
    </div>
  );
}

function SongRow({ spot, change, extra }: { spot: Spot; change?: Change; extra?: React.ReactNode }) {
  const a = spot.track.attributes ?? {};
  return (
    <div className={`cleanup-row ${change ? "chosen" : ""}`}>
      <span className="cleanup-pos muted small" title="Place in the playlist">
        {nf.format(spot.index + 1)}
      </span>
      <Artwork template={a.artwork?.url} size={36} seed={a.name} />
      <SongText track={spot.track} />
      {extra}
    </div>
  );
}

function SongText({ track }: { track: Resource }) {
  const a = track.attributes ?? {};
  const sub = [a.artistName, a.albumName, a.durationInMillis ? formatTime(a.durationInMillis / 1000) : null].filter(Boolean).join(" · ");
  return (
    <span className="cleanup-text" title={`${a.name ?? ""}\n${sub}`}>
      <span className="cleanup-title">
        {a.name}
        {(a.contentRating === "explicit" || a.contentRating === "clean") && <span className="muted small"> ({a.contentRating})</span>}
      </span>
      <span className="muted small">{sub}</span>
    </span>
  );
}

/** Looks for the same song on Apple Music and offers it. */
function Replacement({ gone, present, taken, change, busy, onChoose }: { gone: Resource; present: Set<string | undefined>; taken: Set<string | undefined>; change?: Change; busy: boolean; onChoose: (c: Change | null) => void }) {
  const [found, setFound] = useState<Resource | null | "looking" | "failed">("looking");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setFound("looking");
    findReplacement(gone).then(
      (r) => alive && setFound(r),
      () => alive && setFound("failed")
    );
    return () => {
      alive = false;
    };
  }, [gone, attempt]);

  if (found === "looking") return <p className="cleanup-sub muted small">Looking for a replacement…</p>;
  if (found === "failed")
    return (
      <p className="cleanup-sub muted small">
        Couldn't look for a replacement.{" "}
        <button className="link accent" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </p>
    );
  if (!found) return <p className="cleanup-sub muted small">No replacement found on Apple Music.</p>;
  if (present.has(catalogIdOf(found))) return <p className="cleanup-sub muted small">Apple's replacement for this song is already in this playlist.</p>;
  if (taken.has(catalogIdOf(found))) return <p className="cleanup-sub muted small">You're already adding this song's replacement in another row.</p>;
  const on = !!change && "replace" in change;
  return (
    <div className={`cleanup-row cleanup-swap ${on ? "chosen" : ""}`}>
      <span className="cleanup-pos muted small">New</span>
      <Artwork template={found.attributes?.artwork?.url} size={36} seed={found.attributes?.name} />
      <SongText track={found} />
      <button className={`btn small-btn ${on ? "btn-primary" : ""}`} disabled={busy} aria-pressed={on} onClick={() => onChoose(on ? null : { replace: found })}>
        {on ? "Will replace" : "Replace"}
      </button>
    </div>
  );
}
