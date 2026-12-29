/**
 * Playlist cleanup review: songs you can't play and songs that are in a
 * playlist more than once. Nothing is chosen for you, and nothing changes
 * until you press Apply.
 */
import { useEffect, useMemo, useState } from "react";
import { applyChanges, countSpotsLeft, findIssues, type Change, type Issues, type Spot } from "../lib/cleanup";
import { catalogIdOf } from "../lib/ids";
import { formatTime } from "../lib/queue";
import type { Resource } from "../musickit/types";
import { clearIgnored, findReplacement, ignoredCount, ignoreIssue, markCleanupSeen, visibleIssues } from "../state/cleanup";
import { readCache } from "../state/collections";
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
  const [version, setVersion] = useState(0); // bumps when something is ignored

  const load = async () => {
    const c = await readCache("playlist", id);
    setTracks(c?.tracks ?? []);
    setChoices(new Map());
  };
  useEffect(() => {
    void load();
    markCleanupSeen(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const all = useMemo(() => (tracks ? findIssues(tracks) : null), [tracks]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const issues: Issues | null = useMemo(() => all && visibleIssues(id, all), [all, id, version]);
  const present = useMemo(() => new Set((tracks ?? []).map(catalogIdOf).filter(Boolean)), [tracks]);
  if (!tracks || !issues) return <p className="modal-text">Checking…</p>;

  const choose = (index: number, change: Change | null) =>
    setChoices((c) => {
      const next = new Map(c);
      if (change) next.set(index, change);
      else next.delete(index);
      return next;
    });
  const ignore = (key: string, spots: Spot[]) => {
    ignoreIssue(id, key);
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

  const { unavailable, dupes } = issues;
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
      <button className="link cleanup-keep" disabled={!!busy} onClick={() => ignore(d.key, d.spots)}>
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

      {!unavailable.length && !dupes.length && <div className="empty">Nothing to clean up here.</div>}

      {unavailable.length > 0 && (
        <section>
          <h4>Unavailable ({nf.format(unavailable.length)})</h4>
          <p className="muted small">Apple has taken these down, or they aren't offered in your region.</p>
          {unavailable.slice(0, MAX_ROWS).map((u) => (
            <div className="cleanup-group" key={`${u.key}@${u.spot.index}`}>
              {row(
                u.spot,
                <button
                  className={`btn small-btn ${"remove" in (choices.get(u.spot.index) ?? {}) ? "btn-danger" : ""}`}
                  disabled={!!busy}
                  aria-pressed={"remove" in (choices.get(u.spot.index) ?? {})}
                  onClick={() => choose(u.spot.index, "remove" in (choices.get(u.spot.index) ?? {}) ? null : { remove: true })}
                >
                  {"remove" in (choices.get(u.spot.index) ?? {}) ? "Will remove" : "Remove"}
                </button>
              )}
              {u.elsewhere ? (
                <p className="cleanup-sub muted small">A copy that plays is already in this playlist, at number {nf.format(u.elsewhere.index + 1)}.</p>
              ) : (
                <Replacement gone={u.spot.track} present={present} taken={takenBy(u.spot.index)} change={choices.get(u.spot.index)} busy={!!busy} onChoose={(c) => choose(u.spot.index, c)} />
              )}
              <button className="link cleanup-keep" disabled={!!busy} onClick={() => ignore(u.key, [u.spot])}>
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
