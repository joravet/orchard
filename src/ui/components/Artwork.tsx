import { useEffect, useState } from "react";
import { artworkUrl } from "../lib/queue";

type Props = {
  template?: string;
  size: number;
  alt?: string;
  className?: string;
  round?: boolean;
  /** Used for the generated fallback tile when there's no artwork. */
  seed?: string;
  /** A ready-made image URL to try when the artwork is missing or won't load (e.g. a local file's cover). */
  fallbackSrc?: string;
  /**
   * Keep showing the previous picture until the new one has loaded (the player
   * bar): no blank flash and no broken-image icon between songs.
   */
  steady?: boolean;
};

const isLocalUrl = (u?: string) => !!u && u.startsWith("orchard-local:");

/** Apple artwork with a generated gradient fallback (library playlists often have none). */
export function Artwork({ template, size, alt = "", className = "", round, seed = "", fallbackSrc, steady }: Props) {
  // Failure is remembered per image, not per component: the player bar reuses
  // one <Artwork> for every song, and one failed load mustn't stick to the next.
  const [fail, setFail] = useState<{ src: string; tries: number } | null>(null);
  // Request 2x for crisp HiDPI rendering.
  const primary = artworkUrl(template, size * 2);
  const [primaryFailed, setPrimaryFailed] = useState<string | null>(null);
  const usePrimary = !!primary && primaryFailed !== primary;
  const base = usePrimary ? primary : fallbackSrc;
  const tries = fail && fail.src === base ? fail.tries : 0;
  const failed = tries >= 2;
  // One retry (with a cache-buster) for transient errors: slow network, a cover still being extracted.
  const src = base && tries === 1 ? `${base}${base.includes("?") ? "&" : "?"}retry=1` : base;
  // A load that errored shows nothing (not the browser's broken-image icon) while we retry.
  const [broken, setBroken] = useState<string | null>(null);
  // steady: the last picture that actually loaded.
  const [shown, setShown] = useState<string | null>(null);

  const onError = () => {
    const b = base ?? "";
    setBroken(src ?? null);
    if (usePrimary && fallbackSrc && tries >= 1) return setPrimaryFailed(primary!);
    if (tries === 0) setTimeout(() => setFail((f) => (f && f.src === b && f.tries > 0 ? f : { src: b, tries: 1 })), 700);
    else setFail({ src: b, tries: 2 });
  };

  useEffect(() => {
    if (!steady || !src || failed) return;
    let alive = true;
    const im = new Image();
    im.onload = () => alive && setShown(src);
    im.onerror = () => alive && onError();
    im.src = src;
    return () => {
      alive = false;
      im.onload = im.onerror = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steady, src, failed]);

  const cls = `art ${round ? "art-round" : ""} ${className}`;
  if (!src || failed) {
    // A local file without a cover: just an empty square, no letter tile.
    if (isLocalUrl(base) || (!template && isLocalUrl(fallbackSrc))) return <div className={`${cls} art-empty`} aria-label={alt} />;
    const hue = [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 210);
    return (
      <div
        className={`${cls} art-fallback`}
        style={{ background: `linear-gradient(135deg, hsl(${hue} 55% 42%), hsl(${(hue + 50) % 360} 60% 22%))` }}
        aria-label={alt}
      >
        <span>{(seed.trim()[0] ?? "♪").toUpperCase()}</span>
      </div>
    );
  }
  if (steady) {
    if (!shown) return <div className={`${cls} art-empty`} aria-label={alt} />;
    return <img className={cls} src={shown} alt={alt} draggable={false} />;
  }
  return (
    <img
      className={cls}
      src={src}
      alt={alt}
      loading="lazy"
      draggable={false}
      style={broken === src ? { visibility: "hidden" } : undefined}
      onLoad={() => broken && setBroken(null)}
      onError={onError}
    />
  );
}
