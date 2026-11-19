/** Drag the left edge of the lyrics / queue panel to make it wider or narrower (like Cider). */
import { useRef } from "react";
import { setPanelWidth, uiStore } from "../state/ui";

export function PanelResizer() {
  const ref = useRef<HTMLDivElement>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = ref.current!;
    const app = handle.closest<HTMLElement>(".app")!;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const startX = e.clientX;
    const startW = uiStore.get().panelWidth;
    // Keep at least ~460px for the page itself.
    const sidebar = app.querySelector<HTMLElement>(".sidebar")?.offsetWidth ?? 0;
    const maxW = Math.max(260, Math.min(640, app.clientWidth - sidebar - 460));
    let w = startW;
    app.classList.add("resizing-panel");
    const move = (ev: PointerEvent) => {
      w = Math.min(maxW, Math.max(260, startW + (startX - ev.clientX)));
      app.style.setProperty("--panel-w", `${w}px`); // live, without re-rendering React
    };
    const up = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      app.classList.remove("resizing-panel");
      setPanelWidth(w);
    };
    // Listen on the window: the handle moves with the panel edge while you drag.
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  };
  return (
    <div
      ref={ref}
      className="panel-resizer"
      onPointerDown={onPointerDown}
      onDoubleClick={() => setPanelWidth(330)}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      title="Drag to resize · double-click to reset"
    />
  );
}
