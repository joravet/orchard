/** Choose one of your playlists (artwork, alphabetical, with a filter for long libraries). */
import { useMemo } from "react";
import type { Resource } from "../musickit/types";
import { Artwork } from "./Artwork";
import { Select, type SelectOption } from "./Select";

type Props = {
  playlists: Resource[];
  value: string | null;
  onChange: (p: Resource) => void;
  placeholder?: string;
  disabled?: boolean;
  variant?: "pill" | "link";
  /** Link text (link variant). */
  label?: string;
};

const nameOf = (p: Resource) => p.attributes?.name ?? "Untitled playlist";

export function PlaylistSelect({ playlists, value, onChange, placeholder = "Choose a playlist", disabled, variant = "pill", label }: Props) {
  const options = useMemo<SelectOption[]>(
    () =>
      [...playlists]
        .sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
        .map((p) => ({ value: p.id, label: nameOf(p), art: <Artwork template={p.attributes?.artwork?.url} size={56} seed={nameOf(p)} /> })),
    [playlists]
  );
  return (
    <Select
      options={options}
      value={value}
      onChange={(id) => {
        const p = playlists.find((x) => x.id === id);
        if (p) onChange(p);
      }}
      ariaLabel="Playlist"
      placeholder={placeholder}
      disabled={disabled}
      variant={variant}
      label={label}
      filterable={playlists.length > 7}
      filterPlaceholder="Find a playlist"
    />
  );
}
