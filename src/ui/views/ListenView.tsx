/**
 * Listen List: artists you want to check out, with a wheel to pick one at random.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { getCatalogArtist, suggestions } from "../musickit/catalog";
import { api, storefront } from "../musickit/bridge";
import type { Resource } from "../musickit/types";
import { buildReel } from "../lib/listparse";
import { artistKey } from "../lib/artists";
import { addToList, exportList, importList, listStore, removeFromList, resolveMissing, updateListItem, type ListArtist, type ListStatus } from "../state/listenlist";
import { notify, playTracks } from "../state/player";
import { navigate } from "../state/router";
import { useStore } from "../state/store";
import { Artwork } from "../components/Artwork";
import { closeModal, openModal } from "../components/Modal";
import { CheckCircle, Close, Play, Search, Sparkle } from "../components/icons";
import { PageTitle } from "./common";

type Filter = "todo" | "done" | "all";
const STATUS_LABEL: Record<ListStatus, string> = { todo: "To listen", listening: "Listening", done: "Listened" };

export function ListenView() {
  const { items } = useStore(listStore);
  const [filter, setFilter] = useState<Filter>("todo");
  const [query, setQuery] = useState("");
  useEffect(() => void resolveMissing(), []);

  const counts = useMemo(
    () => ({ todo: items.filter((x) => x.status !== "done").length, done: items.filter((x) => x.status === "done").length, all: items.length }),
    [items]
  );
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((x) => (filter === "all" ? true : filter === "done" ? x.status === "done" : x.status !== "done"))
      .filter((x) => !q || x.name.toLowerCase().includes(q) || x.genre?.toLowerCase().includes(q) || x.note?.toLowerCase().includes(q));
  }, [items, filter, query]);
  const wheelPool = items.filter((x) => x.status === "todo");

  return (
    <div className="page pad listen-page">
      <PageTitle>Listen List</PageTitle>
      <p className="muted listen-sub">Artists you want to check out, without following them in Apple Music. Spin when you can't decide.</p>

      <div className="listen-top">
        <button className="btn btn-primary spin-btn" disabled={!wheelPool.length} onClick={() => openWheel(wheelPool)}>
          <WheelGlyph /> Feeling lucky
        </button>
        <AddArtist />
        <span style={{ flex: 1 }} />
        <button className="btn small-btn" onClick={openImport}>
          Import…
        </button>
        <button className="btn small-btn" disabled={!items.length} onClick={downloadCsv}>
          Export CSV
        </button>
      </div>

      <div className="listen-filters">
        <div className="segmented">
          {(["todo", "done", "all"] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {f === "todo" ? "To listen" : f === "done" ? "Listened" : "All"} <span className="seg-count">{counts[f]}</span>
            </button>
          ))}
        </div>
        <label className="find">
          <Search size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by name, genre or note" spellCheck={false} />
        </label>
      </div>

      {items.length === 0 ? (
        <div className="local-drop listen-empty">
          <h3>Start your list</h3>
          <p className="muted">
            Search for an artist above, use “Listen List” on any artist page, or import your spreadsheet (CSV or a plain list of names; an “Artist” column is
            used if there is one, and “Listened/Done” and “Notes” columns too).
          </p>
          <button className="btn btn-primary" onClick={openImport}>
            Import my spreadsheet
          </button>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty">Nothing here{query ? ` matching “${query}”` : ""}.</div>
      ) : (
        <div className="listen-grid">
          {shown.map((a) => (
            <ListCard key={a.key} a={a} />
          ))}
        </div>
      )}
    </div>
  );
}

function ListCard({ a }: { a: ListArtist }) {
  const open = () => (a.id ? navigate({ name: "artist", id: a.id }) : navigate({ name: "search", term: a.name }));
  return (
    <div className={`listen-card ${a.status}`}>
      <button className="listen-art" onClick={open} title={a.id ? "Open artist" : "Search Apple Music"}>
        <Artwork template={a.artwork} size={120} seed={a.name} round />
        <span className="listen-play" onClick={(e) => (e.stopPropagation(), void playTopSongs(a))} title="Play top songs" role="button">
          <Play size={15} />
        </span>
      </button>
      <div className="listen-name" title={a.name}>
        {a.name}
      </div>
      <div className="listen-meta">
        {a.genre ?? (a.unmatched ? "Not found on Apple Music" : a.id ? "" : "Matching…")}
        {a.note ? <span title={a.note}> · {a.note}</span> : null}
      </div>
      <div className="listen-actions">
        <select
          className={`status-select ${a.status}`}
          value={a.status}
          onChange={(e) => updateListItem(a.key, { status: e.target.value as ListStatus })}
          aria-label="Status"
        >
          {(Object.keys(STATUS_LABEL) as ListStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <button className="icon-btn tiny" title="Remove from list" onClick={() => removeFromList(a.key)}>
          <Close size={13} />
        </button>
      </div>
    </div>
  );
}

async function playTopSongs(a: ListArtist): Promise<void> {
  if (!a.id) {
    notify(`Couldn't find ${a.name} on Apple Music yet.`);
    return;
  }
  try {
    const page = await getCatalogArtist(a.id);
    const top = page.views["top-songs"] ?? [];
    if (!top.length) return notify(`No top songs for ${a.name}.`);
    await playTracks(top, 0, { shuffle: false, context: "artist" });
    if (a.status === "todo") updateListItem(a.key, { status: "listening" });
  } catch (err) {
    notify(`Couldn't load ${a.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// --- adding ---------------------------------------------------------------------------

function AddArtist() {
  const { items } = useStore(listStore);
  const listIds = useMemo(() => new Set(items.map((x) => x.id).filter(Boolean)), [items]);
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Resource[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef("");
  useEffect(() => {
    clearTimeout(timer.current);
    const t = term.trim();
    latest.current = t;
    if (t.length < 2) return setHits([]);
    timer.current = setTimeout(async () => {
      try {
        // A real artist search (up to 10), so same-name artists all show up.
        const page = await api(`/v1/catalog/${storefront()}/search`, { term: t, types: "artists", limit: 10 });
        let res = page.results?.artists?.data ?? [];
        if (!res.length) res = (await suggestions(t)).filter((r) => r.type === "artists");
        if (latest.current === t) setHits(res.slice(0, 10));
      } catch {
        setHits([]);
      }
    }, 250);
  }, [term]);
  const add = (name: string, r?: Resource) => {
    if (!name.trim()) return;
    const ok = addToList({ name: r?.attributes?.name ?? name.trim(), id: r?.id, artwork: r?.attributes?.artwork?.url, genre: r?.attributes?.genreNames?.[0] });
    notify(ok ? `Added ${r?.attributes?.name ?? name}` : `${r?.attributes?.name ?? name} is already on your list`, 2000);
    setTerm("");
    setHits([]);
  };
  // Results close when you click anywhere else (or press Esc); focusing or
  // typing in the box opens them again.
  const [open, setOpen] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (boxRef.current && !e.composedPath().includes(boxRef.current)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, []);

  return (
    <div className="add-artist" ref={boxRef}>
      <label className="find">
        <Search size={14} />
        <input
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") return setOpen(false);
            if (e.key === "Enter") add(term, hits.find((h) => artistKey(h.attributes?.name ?? "") === artistKey(term)));
          }}
          placeholder="Add an artist…"
          spellCheck={false}
        />
      </label>
      {open && hits.length > 0 && (
        <div className="add-artist-pop">
          {hits.map((h) => {
            const have = listIds.has(h.id);
            return (
              <button key={h.id} className="add-artist-row" disabled={have} onClick={() => add(h.attributes?.name ?? "", h)}>
                <Artwork template={h.attributes?.artwork?.url} size={32} seed={h.attributes?.name} round />
                <span>{h.attributes?.name}</span>
                <span className="muted small">{have ? "On your list" : h.attributes?.genreNames?.join(", ")}</span>
              </button>
            );
          })}
          <button className="add-artist-row muted" onClick={() => add(term)}>
            Add “{term.trim()}” as typed
          </button>
        </div>
      )}
    </div>
  );
}

function openImport(): void {
  let text = "";
  const doImport = (t: string) => {
    const { added, skipped } = importList(t);
    closeModal();
    notify(`Imported ${added} artist${added === 1 ? "" : "s"}${skipped ? ` (${skipped} already on the list)` : ""}. Matching them to Apple Music…`, 5000);
  };
  openModal({
    title: "Import your list",
    body: (
      <div className="modal-text import-body">
        <p>
          In your spreadsheet: <b>File → Download → CSV</b> (Google Sheets) or <b>Save As → CSV</b> (Excel), then pick the file. Or just copy the column and paste
          it below.
        </p>
        <input
          type="file"
          accept=".csv,.tsv,.txt"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) doImport(await f.text());
          }}
        />
        <textarea placeholder={"Artist\nAdo\nKenshi Yonezu\n…"} onChange={(e) => (text = e.target.value)} spellCheck={false} />
      </div>
    ),
    footer: (
      <>
        <button className="btn" onClick={closeModal}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={() => text.trim() && doImport(text)}>
          Import pasted list
        </button>
      </>
    ),
  });
}

function downloadCsv(): void {
  const blob = new Blob([exportList()], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "listen-list.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// --- the slot machine -------------------------------------------------------------------

const ROW = 68; // px per reel row
const REEL_LEN = 46;
const SPIN_MS = 4600;

function openWheel(pool: ListArtist[]): void {
  openModal({ title: "Feeling lucky?", body: <SlotMachine pool={pool} /> });
}

/**
 * A reel of artists spins past and stops on the pick. The pick is drawn from
 * your whole "To listen" list (every artist has the same chance); the names
 * flying by are just a random handful for show.
 */
function SlotMachine({ pool }: { pool: ListArtist[] }) {
  const [reel, setReel] = useState(() => buildReel(pool, REEL_LEN)!);
  const [offset, setOffset] = useState(0); // rows scrolled
  const [spinning, setSpinning] = useState(false);
  const [winner, setWinner] = useState<ListArtist | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const spin = () => {
    if (spinning) return;
    // Start the new reel from what's showing now, so it doesn't jump.
    const showing = reel.strip[offset + 1];
    const next = buildReel(pool, REEL_LEN + Math.floor(Math.random() * 8), showing)!;
    setReel(next);
    setOffset(0);
    setWinner(null);
    setSpinning(true);
    // Two frames: paint the reset position, then animate to the winner.
    requestAnimationFrame(() => requestAnimationFrame(() => setOffset(next.winnerAt - 1)));
    timer.current = setTimeout(() => {
      setSpinning(false);
      setWinner(next.winner);
    }, SPIN_MS + 80);
  };

  return (
    <div className="slot-wrap">
      <div className="slot-machine">
        <div className="slot-window" style={{ height: ROW * 3 }}>
          <div
            className={`slot-strip ${spinning ? "spinning" : ""}`}
            style={{
              transform: `translateY(${-offset * ROW}px)`,
              transition: spinning ? `transform ${SPIN_MS}ms cubic-bezier(0.15, 0.6, 0.12, 1)` : "none",
            }}
          >
            {reel.strip.map((a, i) => (
              <div key={i} className={`slot-row ${!spinning && i === offset + 1 ? "is-pick" : ""}`} style={{ height: ROW }}>
                <Artwork template={a.artwork} size={48} seed={a.name} round />
                <div className="slot-text">
                  <div className="slot-name">{a.name}</div>
                  <div className="slot-genre">{a.genre ?? ""}</div>
                </div>
              </div>
            ))}
          </div>
          <div className="slot-payline" style={{ top: ROW, height: ROW }} />
        </div>
      </div>
      <div className="muted small">
        Picks from all {pool.length} artist{pool.length === 1 ? "" : "s"} you haven't listened to yet; every one has the same chance.
      </div>
      {winner ? (
        <div className="wheel-result">
          <Artwork template={winner.artwork} size={64} seed={winner.name} round />
          <div className="wheel-result-text">
            <div className="muted small">Tonight you're listening to</div>
            <div className="wheel-winner">{winner.name}</div>
          </div>
          <div className="wheel-result-actions">
            <button className="btn btn-primary small-btn" onClick={() => (closeModal(), void playTopSongs(winner))}>
              <Play size={13} /> Play top songs
            </button>
            <button
              className="btn small-btn"
              onClick={() => {
                closeModal();
                if (winner.id) navigate({ name: "artist", id: winner.id });
                else navigate({ name: "search", term: winner.name });
              }}
            >
              Open
            </button>
            <button className="btn small-btn" onClick={spin}>
              <Sparkle size={13} /> Spin again
            </button>
          </div>
        </div>
      ) : (
        <button className="btn btn-primary spin-go" onClick={spin} disabled={spinning}>
          {spinning ? "Spinning…" : "Spin"}
        </button>
      )}
      {winner && (
        <button className="link muted small" onClick={() => updateListItem(winner.key, { status: "done" })}>
          <CheckCircle size={12} /> Already know them? Mark as listened
        </button>
      )}
    </div>
  );
}

function WheelGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" opacity=".7" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
    </svg>
  );
}
