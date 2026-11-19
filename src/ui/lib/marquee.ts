/**
 * Shared full-name tooltip used by <Marquee> (components/Marquee.tsx).
 * One tooltip element lives in an overlay layer above the app.
 */
const TIP_DELAY = 450;

let tip: HTMLDivElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function installTooltipLayer(overlay: HTMLElement): void {
  tip = document.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  overlay.appendChild(tip);
}

export function showTip(anchor: HTMLElement, text: string): void {
  hideTip();
  if (!tip || !text) return;
  timer = setTimeout(() => {
    if (!tip || !anchor.isConnected) return;
    tip.textContent = text;
    tip.classList.add("show");
    const r = anchor.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - t.width - 8));
    const above = r.top - t.height - 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${above > 8 ? above : r.bottom + 8}px`;
  }, TIP_DELAY);
}

export function hideTip(): void {
  clearTimeout(timer);
  tip?.classList.remove("show");
}
