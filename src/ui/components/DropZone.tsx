/**
 * Drag music files or folders anywhere onto Orchard: add them to Local Files
 * (play them here, in original quality) or import them into Apple Music.
 */
import { useEffect, useState } from "react";
import { native } from "../native";
import { addPaths, importToAppleMusic } from "../state/local";
import { navigate } from "../state/router";
import { closeModal, openModal } from "./Modal";

export function DropZone() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!native.local) return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const overFn = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => native.local!.pathForFile(f)).filter(Boolean);
      if (paths.length) void ask(paths);
    };
    window.addEventListener("dragenter", enter, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("dragover", overFn, true);
    window.addEventListener("drop", drop, true);
    return () => {
      window.removeEventListener("dragenter", enter, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("dragover", overFn, true);
      window.removeEventListener("drop", drop, true);
    };
  }, []);

  return over ? (
    <div className="drop-overlay">
      <div className="drop-card">
        <div className="drop-title">Drop music here</div>
        <div className="muted">Add to Local Files or import into Apple Music</div>
      </div>
    </div>
  ) : null;
}

async function ask(paths: string[]): Promise<void> {
  const count = await native.local!.countAudio(paths);
  if (!count) {
    openModal({ title: "No music found", body: <p className="modal-text">Those files aren't audio files Orchard knows (MP3, M4A, FLAC, WAV, OGG, Opus, AIFF).</p> });
    return;
  }
  const what = `${count} song${count === 1 ? "" : "s"}`;
  openModal({
    title: `Add ${what}`,
    body: (
      <div className="modal-text">
        <p>
          <b>Local Files</b> plays them right here, in their original quality. Orchard remembers the folder they're in.
        </p>
        <p>
          <b>Apple Music</b> copies them into Apple Music's “Automatically Add” folder. The Apple Music app adds them to your library (Songs, not a
          playlist) and, with Sync Library on, uploads them so they show up in Orchard and on your phone. Songs you already have in Apple Music would
          become duplicates.
        </p>
      </div>
    ),
    footer: (
      <>
        <button className="btn" onClick={closeModal}>
          Cancel
        </button>
        <button
          className="btn"
          onClick={() => {
            closeModal();
            void importToAppleMusic(paths);
          }}
        >
          Import to Apple Music
        </button>
        <button
          className="btn btn-primary"
          autoFocus
          onClick={() => {
            closeModal();
            navigate({ name: "local" });
            void addPaths(paths);
          }}
        >
          Add to Local Files
        </button>
      </>
    ),
  });
}
