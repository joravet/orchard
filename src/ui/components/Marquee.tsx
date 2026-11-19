/**
 * Text that ends in "…" when it doesn't fit. On hover, if it's cut off, it
 * slides back and forth (GPU transform, so it's smooth) and a tooltip shows
 * the full text. React owns all of it, so re-renders can't break it.
 */
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { hideTip, showTip } from "../lib/marquee";

type Props = {
  children: ReactNode;
  className?: string;
  /** Tooltip text; defaults to the rendered text. */
  title?: string;
};

export function Marquee({ children, className = "", title }: Props) {
  const outer = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);

  const enter = () => {
    const el = outer.current;
    if (!el) return;
    const overflow = el.scrollWidth - el.clientWidth;
    if (overflow <= 1) return;
    setShift(overflow + 10);
    showTip(el, (title ?? el.textContent ?? "").trim());
  };
  const leave = () => {
    setShift(0);
    hideTip();
  };

  const style = shift
    ? ({ "--mq-shift": `${-shift}px`, "--mq-dur": `${Math.min(14, 2.5 + shift / 30)}s` } as CSSProperties)
    : undefined;

  return (
    <span ref={outer} className={`mq-outer ${shift ? "running" : ""} ${className}`} onMouseEnter={enter} onMouseLeave={leave}>
      <span className="mq-inner" style={style}>
        {children}
      </span>
    </span>
  );
}
