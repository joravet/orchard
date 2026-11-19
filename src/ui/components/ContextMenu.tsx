import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createStore, useStore } from "../state/store";

export type MenuAction = { label: string; action: () => void; disabled?: boolean; danger?: boolean; icon?: ReactNode };
export type MenuIconRow = { icons: { label: string; icon: ReactNode; active?: boolean; action: () => void }[] };
export type MenuItem = MenuAction | MenuIconRow | "separator";

const menuStore = createStore<{ x: number; y: number; items: MenuItem[] | null }>({ x: 0, y: 0, items: null });

export function openContextMenu(event: { clientX: number; clientY: number; preventDefault(): void }, items: MenuItem[]) {
  event.preventDefault();
  menuStore.set({ x: event.clientX, y: event.clientY, items });
}

const close = () => menuStore.set({ items: null });

/** Replace the open menu's items (e.g. once an async rating has loaded). */
export function updateContextMenu(items: MenuItem[]): void {
  if (menuStore.get().items) menuStore.set({ items });
}

/** Rendered once at the app root. */
export function ContextMenuHost() {
  const { x, y, items } = useStore(menuStore);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // offset sizes ignore the opening animation's scale
    const M = 12;
    const width = el.offsetWidth;
    const height = Math.min(el.scrollHeight, window.innerHeight - 2 * M);
    const W = window.innerWidth;
    const H = window.innerHeight;
    // Open to the left / upwards when there isn't room, and never touch the edges.
    let left = x + width + M > W ? x - width : x;
    let top = y + height + M > H ? y - height : y;
    left = Math.max(M, Math.min(left, W - width - M));
    top = Math.max(M, Math.min(top, H - height - M));
    setPos({ x: left, y: top });
  }, [x, y, items]);

  useEffect(() => {
    if (!items) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
  }, [items]);

  if (!items) return null;
  return (
    <div className="menu-backdrop" onMouseDown={close} onContextMenu={(e) => (e.preventDefault(), close())}>
      <div className="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
        {items.map((item, i) =>
          item === "separator" ? (
            <div key={i} className="menu-sep" />
          ) : "icons" in item ? (
            <div key={i} className="menu-icons">
              {item.icons.map((ic) => (
                <button
                  key={ic.label}
                  className={`menu-icon ${ic.active ? "on" : ""}`}
                  title={ic.label}
                  aria-label={ic.label}
                  onClick={() => {
                    close();
                    ic.action();
                  }}
                >
                  {ic.icon}
                </button>
              ))}
            </div>
          ) : (
            <button
              key={i}
              className={`menu-item ${item.danger ? "danger" : ""}`}
              disabled={item.disabled}
              onClick={() => {
                close();
                item.action();
              }}
            >
              {item.icon && <span className="menu-item-icon">{item.icon}</span>}
              {item.label}
            </button>
          )
        )}
      </div>
    </div>
  );
}
