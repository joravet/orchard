/**
 * Settings in their own window-like panel over the app (like Cider), so they
 * have room even with the sidebar and lyrics/queue open.
 */
import { useEffect, useRef } from "react";
import { ScrollContext } from "../lib/hooks";
import { openSettings } from "../state/ui";
import { SettingsView } from "../views/SettingsView";
import { Close } from "./icons";

export function SettingsOverlay() {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") openSettings(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="settings-overlay" onPointerDown={(e) => e.target === e.currentTarget && openSettings(false)}>
      <div className="settings-window" role="dialog" aria-label="Settings">
        <button className="icon-btn settings-close" onClick={() => openSettings(false)} aria-label="Close settings" title="Close (Esc)">
          <Close size={16} />
        </button>
        <ScrollContext.Provider value={scrollRef}>
          <div className="settings-scroll" ref={scrollRef}>
            <SettingsView />
          </div>
        </ScrollContext.Provider>
      </div>
    </div>
  );
}
