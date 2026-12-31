/** Stats: how much you listened and to what, by year and month. Data: state/stats.ts. */
import { useEffect, useState, type ReactNode } from "react";
import { Artwork } from "../components/Artwork";
import { Play, PlaylistAdd, Refresh, Shuffle } from "../components/icons";
import { openPlaylistPicker } from "../components/PlaylistPicker";
import { Select } from "../components/Select";
import { openTrackMenu } from "../components/trackMenu";
import { hideTip, showTip } from "../lib/marquee";
import { compareMonths, daysCovered, formatHours, monthBars, monthId, parsePeriod, yearId, type Bar, type ItemStat, type PeriodId } from "../lib/stats";
import type { Resource } from "../musickit/types";
import { playTracks, shufflePlay } from "../state/player";
import { navigate } from "../state/router";
import { loadStats, statsStore } from "../state/stats";
import { useStore } from "../state/store";
import { ErrorState, Loading, PageTitle } from "./common";

const nf = new Intl.NumberFormat("en-US");
const monthName = (m: number, style: "long" | "short" | "narrow" = "long") => new Date(2026, m - 1, 1).toLocaleString("en-US", { month: style });
const plays = (n: number) => `${nf.format(n)} play${n === 1 ? "" : "s"}`;
const SHORT = 10;

export function StatsView() {
  const s = useStore(statsStore);
  const [picked, setPicked] = useState<PeriodId | null>(null);
  useEffect(() => void loadStats(), []);

  const years = Object.values(s.periods)
    .flatMap((p) => (p.summary && !p.summary.month ? [p.summary.year] : []))
    .sort((a, b) => b - a);
  // In January the new year has nothing to browse yet, so start on the last one that does.
  const year = picked ? parsePeriod(picked).year : (years.find((y) => Array.from({ length: 12 }, (_, i) => s.periods[monthId(y, i + 1)]?.summary).some(Boolean)) ?? years[0]);
  const yearSum = year ? s.periods[yearId(year)]?.summary : null;

  if (!yearSum) {
    return (
      <div className="page pad">
        <PageTitle>Stats</PageTitle>
        {s.error ? (
          <ErrorState error={s.error} onRetry={() => void loadStats(true)} />
        ) : !s.asked || s.loading ? (
          <Loading label="Adding up your listening…" />
        ) : (
          <div className="empty">
            <div>Apple Music has no stats for you yet.</div>
            <div className="muted small">They show up after you've listened for a while. “Use Listening History” has to be on in Apple Music's settings on your devices.</div>
          </div>
        )}
      </div>
    );
  }

  const months = Array.from({ length: 12 }, (_, i) => s.periods[monthId(year, i + 1)]?.summary);
  const shown = (picked && s.periods[picked]?.summary) || yearSum;
  const songs = s.periods[shown.id]?.songs ?? [];
  const songById = new Map(songs.map((x) => [x.id, x]));
  const topSongs = shown.songs.flatMap((x, i) => (songById.has(x.id) ? [{ song: songById.get(x.id)!, plays: x.plays, rank: i + 1 }] : []));
  const tracks = topSongs.map((x) => x.song);
  const title = shown.month ? `${monthName(shown.month)} ${year}` : String(year);
  const first = months.find(Boolean)?.id; // Apple may have started counting partway through it
  const days = daysCovered(shown, shown.id === first);
  const versus = shown.month && shown.month > 1 ? compareMonths(shown, months[shown.month - 2], monthName(shown.month - 1), months[shown.month - 2]?.id === first) : null;

  return (
    <div className="page pad stats">
      <PageTitle
        actions={
          <>
            {years.length > 1 && <Select ariaLabel="Year" value={year} options={years.map((y) => ({ value: y, label: String(y) }))} onChange={(y) => setPicked(yearId(y))} />}
            <button className="icon-btn" onClick={() => void loadStats(true)} disabled={s.loading} title="Refresh" aria-label="Refresh">
              <Refresh size={16} />
            </button>
          </>
        }
      >
        Stats
      </PageTitle>
      {s.error && (
        <p className="muted small" role="status" title={s.error}>
          Couldn't refresh everything just now, so some numbers may be older.
        </p>
      )}

      <MonthChart year={year} bars={monthBars(yearSum, months)} selected={shown.month} loading={s.loading} onSelect={(m) => setPicked(m ? monthId(year, m) : yearId(year))} />

      <div className="stats-head">
        <h2>{title}</h2>
        {shown.month && (
          <button className="link accent" onClick={() => setPicked(yearId(year))}>
            Show all of {year}
          </button>
        )}
      </div>
      <dl className="stats-tiles">
        <Tile label="Time listened" value={formatHours(shown.minutes)} note={versus ?? `${nf.format(shown.minutes)} minutes`} />
        {days > 0 && <Tile label="Average day" value={formatHours(shown.minutes / days)} />}
        <Tile label="Different songs" value={nf.format(shown.songCount)} />
        <Tile label="Different artists" value={nf.format(shown.artistCount)} />
      </dl>

      <div className="stats-lists">
        <TopList
          key={`songs-${shown.id}`}
          title="Top songs"
          actions={
            tracks.length > 0 && (
              <>
                <button className="icon-btn" onClick={() => void playTracks(tracks, 0, { shuffle: false, context: "other" })} title="Play these songs" aria-label="Play top songs">
                  <Play size={15} />
                </button>
                <button className="icon-btn" onClick={() => void shufflePlay(tracks, "other")} title="Shuffle these songs" aria-label="Shuffle top songs">
                  <Shuffle size={15} />
                </button>
                <button
                  className="icon-btn"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    openPlaylistPicker(tracks, { x: r.left, y: r.bottom + 6 });
                  }}
                  title="Add these songs to a playlist"
                  aria-label="Add top songs to a playlist"
                >
                  <PlaylistAdd size={16} />
                </button>
              </>
            )
          }
          rows={topSongs.map(({ song, plays: n, rank }, i) => ({
            rank,
            key: song.id,
            item: song,
            sub: song.attributes?.artistName,
            value: plays(n),
            action: `Play ${song.attributes?.name}`,
            open: () => void playTracks(tracks, i, { shuffle: false, context: "other" }),
            menu: (e) => openTrackMenu(e, song),
          }))}
        />
        <TopList
          key={`artists-${shown.id}`}
          title="Top artists"
          round
          rows={shown.artists.map((x) => itemRow(x, `${formatHours(x.minutes)} listened`, () => navigate({ name: "artist", id: x.item.id })))}
        />
        <TopList key={`albums-${shown.id}`} title="Top albums" rows={shown.albums.map((x) => itemRow(x, x.item.attributes?.artistName, () => navigate({ name: "album", id: x.item.id })))} />
        {shown.genres.length > 0 && (
          <section className="stats-list">
            <div className="stats-list-head">
              <h3>Top genres</h3>
            </div>
            <ol className="stats-genres">
              {shown.genres.map((g) => (
                <li key={g.name}>
                  <span>{g.name}</span>
                  <span className="muted small">{formatHours(g.minutes)}</span>
                  <span className="stats-genre-bar" aria-hidden style={{ width: `${(g.minutes / Math.max(1, ...shown.genres.map((x) => x.minutes))) * 100}%` }} />
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      <p className="muted small stats-foot">
        Counted by Apple Music for your whole account, so listening outside Orchard is included.
        {yearSum.to && year === years[0] && ` The latest play counted so far is from ${new Date(yearSum.to).toLocaleDateString("en-US", { month: "long", day: "numeric" })}.`} If a device seems to be missing, check that “Use Listening History” is on in its Music settings.
      </p>
    </div>
  );
}

const itemRow = (x: ItemStat, sub: string | undefined, open: () => void): Row => ({ key: x.item.id, item: x.item, sub, value: plays(x.plays), action: `Open ${x.item.attributes?.name}`, open });

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="stats-tile">
      <dt className="muted small">{label}</dt>
      <dd>{value}</dd>
      {note && <dd className="muted small stats-tile-note">{note}</dd>}
    </div>
  );
}

/** A round number of hours at or above the biggest month, so the gridlines read well. */
function niceTop(hours: number): number {
  const step = 10 ** Math.floor(Math.log10(Math.max(1, hours)));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((n) => n * step).find((n) => n >= hours) ?? hours;
}

/** Hours per month. The bars are also how you pick a month. */
function MonthChart({ year, bars, selected, loading, onSelect }: { year: number; bars: Bar[]; selected?: number; loading: boolean; onSelect: (month: number | null) => void }) {
  const top = niceTop(Math.max(...bars.map((b) => b.minutes)) / 60);
  const highest = bars.reduce((a, b) => (b.minutes > a.minutes ? b : a));
  if (!bars.some((b) => b.kind !== "none")) return loading ? <Loading label="Loading months…" /> : null;
  const estimate = bars.find((b) => b.kind === "estimate");
  return (
    <figure className="stats-chart">
      <figcaption className="muted small">Hours per month in {year}. Click a month to see it.</figcaption>
      <div className="stats-plot">
        {[1, 0.5, 0].map((f) => (
          <span key={f} className="stats-grid" style={{ bottom: `${f * 100}%` }} aria-hidden>
            <span>{nf.format(top * f)}</span>
          </span>
        ))}
        {bars.map((b) => {
          const text = b.kind === "none" ? `${monthName(b.month)}: no stats` : `${monthName(b.month)}: ${b.kind === "estimate" ? "about " : ""}${formatHours(b.minutes)}${b.kind === "estimate" ? " so far" : ""}`;
          return (
            <button
              key={b.month}
              className={`stats-bar ${b.kind} ${selected === b.month ? "on" : ""} ${selected && selected !== b.month ? "dim" : ""}`}
              aria-disabled={b.kind !== "known"}
              aria-pressed={selected === b.month}
              aria-label={text}
              onClick={() => b.kind === "known" && onSelect(selected === b.month ? null : b.month)}
              onMouseEnter={(e) => showTip(e.currentTarget, text)}
              onMouseLeave={hideTip}
            >
              <span className="stats-fill" style={{ height: `${(b.minutes / 60 / top) * 100}%` }}>
                {(selected ? selected === b.month : b === highest) && <span className="stats-bar-value">{nf.format(Math.round(b.minutes / 60))}</span>}
              </span>
              <span className="stats-bar-name">{monthName(b.month, "short")}</span>
            </button>
          );
        })}
      </div>
      {estimate && (
        <p className="muted small stats-chart-note">
          {monthName(estimate.month)} is worked out from the year's total. Its songs and artists show up once Apple closes the month.
        </p>
      )}
    </figure>
  );
}

type Row = { /** Its place, if songs above it are gone from Apple Music. */ rank?: number; key: string; item: Resource; sub?: string; value: string; action: string; open: () => void; menu?: (e: React.MouseEvent) => void };

function TopList({ title, rows, round, actions }: { title: string; rows: Row[]; round?: boolean; actions?: ReactNode }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  return (
    <section className="stats-list">
      <div className="stats-list-head">
        <h3>{title}</h3>
        {actions}
      </div>
      <ol>
        {rows.slice(0, all ? undefined : SHORT).map((r, i) => (
          <li key={r.key}>
            <button className="stats-row" onClick={r.open} onContextMenu={r.menu} aria-label={`${r.rank ?? i + 1}. ${r.action}, ${r.value}`}>
              <span className="stats-rank muted">{r.rank ?? i + 1}</span>
              <Artwork template={r.item.attributes?.artwork?.url} size={40} seed={r.item.attributes?.name} round={round} />
              <span className="stats-text" title={[r.item.attributes?.name, r.sub].filter(Boolean).join("\n")}>
                <span>{r.item.attributes?.name}</span>
                <span className="muted small">{r.sub}</span>
              </span>
              <span className="muted small stats-value">{r.value}</span>
            </button>
          </li>
        ))}
      </ol>
      {rows.length > SHORT && (
        <button className="link accent stats-more" onClick={() => setAll((v) => !v)}>
          {all ? `Show top ${SHORT}` : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}
