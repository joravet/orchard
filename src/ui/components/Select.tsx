/**
 * Orchard's dropdown. Replaces native <select>: on Windows the open list of a
 * native select is drawn by the OS (white, washed-out text) and ignores the
 * app's look. This one is a themed popover with keyboard support.
 *
 * The list is portalled to the top of the UI's shadow root with fixed
 * positioning, so scroll areas and clipped containers (settings, list rows)
 * can't cut it off, and it flips up/left when there's no room.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "./icons";

export type SelectOption<V extends string | number = string> = {
  value: V;
  label: string;
  disabled?: boolean;
  /** Leading picture (e.g. playlist artwork). */
  art?: ReactNode;
};

type Props<V extends string | number> = {
  options: SelectOption<V>[];
  value: V | null | undefined;
  onChange: (value: V) => void;
  /** Accessible name (shown nowhere when there's a visible label). */
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  /** "pill": select-like button; "link": inline text that opens the same list. */
  variant?: "pill" | "link";
  size?: "md" | "sm";
  /** Link text (link variant). */
  label?: string;
  /** Show a "Find…" box (default: more than 10 options). */
  filterable?: boolean;
  filterPlaceholder?: string;
  /** Extra class on the trigger (e.g. a state color). */
  className?: string;
  defaultOpen?: boolean;
  onClose?: () => void;
};

export function Select<V extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  placeholder = "Choose…",
  disabled,
  variant = "pill",
  size = "md",
  label,
  filterable,
  filterPlaceholder = "Find",
  className = "",
  defaultOpen,
  onClose,
}: Props<V>) {
  const [open, setOpen] = useState(!!defaultOpen && !disabled);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number; up: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const canFilter = filterable ?? options.length > 10;
  const current = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    setPos(null);
    if (refocus) trigger.current?.focus();
    onClose?.();
  };
  const choose = (o: SelectOption<V> | undefined) => {
    if (!o || o.disabled) return;
    if (o.value !== value) onChange(o.value);
    close();
  };
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < shown.length; i += dir) if (!shown[i].disabled) return i;
    return from;
  };

  // Place the list under the trigger (or above it, or shifted left) inside the window.
  const place = () => {
    const t = trigger.current?.getBoundingClientRect();
    const p = pop.current;
    if (!t || !p) return;
    const M = 10;
    const w = p.offsetWidth;
    const h = p.offsetHeight;
    const below = window.innerHeight - t.bottom - M;
    const up = h + 6 > below && t.top - M > below;
    const left = Math.max(M, Math.min(t.left, window.innerWidth - w - M));
    const top = up ? Math.max(M, t.top - 6 - h) : t.bottom + 6;
    setPos((prev) => (prev && prev.left === left && prev.top === top && prev.up === up ? prev : { left, top, up, minWidth: t.width }));
  };
  useLayoutEffect(() => {
    if (open) place();
  }, [open, shown.length]);

  // On open: start on the current value; focus the filter (or the list).
  useEffect(() => {
    if (!open) return;
    const at = options.findIndex((o) => o.value === value);
    setActive(at >= 0 ? at : step(-1, 1));
    requestAnimationFrame(() => (canFilter ? filterRef.current : listRef.current)?.focus({ preventScroll: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open && query) setActive(step(-1, 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  // Close on an outside click, a page scroll or a window resize/blur.
  useEffect(() => {
    if (!open) return;
    const root = trigger.current?.getRootNode() as Document | ShadowRoot | undefined;
    const onDown = (e: Event) => {
      const path = e.composedPath();
      if (!path.includes(trigger.current!) && !(pop.current && path.includes(pop.current))) close(false);
    };
    const onScroll = (e: Event) => {
      if (pop.current && e.composedPath().includes(pop.current)) return;
      close(false);
    };
    const onWin = () => close(false);
    document.addEventListener("mousedown", onDown, true);
    root?.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onWin);
    window.addEventListener("blur", onWin);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      root?.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onWin);
      window.removeEventListener("blur", onWin);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") setActive((i) => step(i, 1));
    else if (e.key === "ArrowUp") setActive((i) => step(i, -1));
    else if (e.key === "Home" && !canFilter) setActive(step(-1, 1));
    else if (e.key === "End" && !canFilter) setActive(step(shown.length, -1));
    else if (e.key === "Enter" || (e.key === " " && !canFilter)) choose(shown[active]);
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") return close(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const root = open ? (trigger.current?.getRootNode() as ShadowRoot | Document | undefined) : undefined;
  const host = root && "host" in root ? root : document.body;
  const activeId = shown[active] ? `${listId}-${active}` : undefined;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`sel-trigger ${variant} ${size} ${open ? "open" : ""} ${className}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={variant === "link" ? `${label ?? ariaLabel}, ${current?.label ?? "none"}` : `${ariaLabel}: ${current?.label ?? placeholder}`}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="sel-label">{variant === "link" ? label : (current?.label ?? placeholder)}</span>
        {variant === "pill" && <ChevronDown size={size === "sm" ? 13 : 15} />}
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className={`sel-pop ${pos?.up ? "up" : ""}`}
            style={pos ? { left: pos.left, top: pos.top, minWidth: Math.max(180, pos.minWidth) } : { visibility: "hidden", left: 0, top: 0 }}
            onKeyDown={onKey}
          >
            {canFilter && (
              <label className="sel-filter">
                <Search size={14} />
                <input
                  ref={filterRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={filterPlaceholder}
                  aria-label={filterPlaceholder}
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                />
              </label>
            )}
            <ul className="sel-list" role="listbox" id={listId} ref={listRef} tabIndex={canFilter ? -1 : 0} aria-label={ariaLabel} aria-activedescendant={activeId}>
              {shown.map((o, i) => (
                <li
                  key={String(o.value)}
                  id={`${listId}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={o.value === value}
                  aria-disabled={o.disabled || undefined}
                  className={`sel-option ${i === active ? "active" : ""} ${o.value === value ? "selected" : ""} ${o.disabled ? "disabled" : ""} ${o.art ? "has-art" : ""}`}
                  onMouseMove={() => !o.disabled && i !== active && setActive(i)}
                  onClick={() => choose(o)}
                >
                  {o.art}
                  <span className="sel-option-label">{o.label}</span>
                  {o.value === value ? <Check size={15} /> : <span />}
                </li>
              ))}
              {!shown.length && <li className="sel-none">Nothing matches “{query}”.</li>}
            </ul>
          </div>,
          host
        )}
    </>
  );
}
