/**
 * Right-click menu for a song (Cider's menu, minus "Report a Problem").
 */
import { albumOf, artistsOf, catalogIdOf, getRating, libraryIdOf, setRating, shareUrl, type Rating } from "../musickit/edit";
import { lastfmLove } from "../state/lastfm";
import type { Resource } from "../musickit/types";
import { formatTime, isPlayable } from "../lib/queue";
import { addToLibrary } from "../musickit/catalog";
import { canEdit, removeFromPlaylist, removeManyFromPlaylist, removeSongFromLibrary } from "../state/membership";
import { notify, playLater, playNext, playStation, playTracks, queueMany } from "../state/player";
import { isPinned, togglePin } from "../state/pins";
import { navigate } from "../state/router";
import { openContextMenu, updateContextMenu, type MenuItem } from "./ContextMenu";
import { confirmDialog, openModal } from "./Modal";
import { openPlaylistPicker } from "./PlaylistPicker";
import { importToAppleMusic, isLocal, localTrackById, qualityLabel } from "../state/local";
import { native } from "../native";
import { Mic, Share, Star, ThumbDown } from "./icons";

export type TrackMenuContext = {
  /** The playlist being viewed, if any (enables "Remove from Playlist"). */
  playlist?: Resource;
  /** Play this track (in the list's context). */
  play?: () => void;
};

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function openTrackMenu(event: React.MouseEvent | MouseEvent, track: Resource, ctx: TrackMenuContext = {}): void {
  if (isLocal(track)) return openLocalMenu(event, [track], ctx.play);
  const anchor = { x: event.clientX, y: event.clientY };
  let rating: Rating = 0;
  const build = () => buildItems(track, ctx, anchor, rating);
  openContextMenu(event, build());
  // Fill in Love / Dislike state once Apple answers.
  void getRating(track).then((r) => {
    rating = r;
    updateContextMenu(build());
  });
}

function buildItems(track: Resource, ctx: TrackMenuContext, anchor: { x: number; y: number }, rating: Rating): MenuItem[] {
  const playable = isPlayable(track);
  const name = track.attributes?.name ?? "this song";
  const inLibrary = !!libraryIdOf(track);
  const hasCatalog = !!catalogIdOf(track);
  const pinned = isPinned(track);

  return [
    {
      icons: [
        { label: rating === 1 ? "Unlove" : "Love", icon: <Star size={17} filled={rating === 1} />, active: rating === 1, action: () => void rate(track, rating === 1 ? 0 : 1) },
        { label: rating === -1 ? "Remove Dislike" : "Suggest Less", icon: <ThumbDown size={17} filled={rating === -1} />, active: rating === -1, action: () => void rate(track, rating === -1 ? 0 : -1) },
        { label: "Copy Link", icon: <Share size={17} />, action: () => void share(track) },
      ],
    },
    "separator",
    { label: pinned ? "Unpin" : "Pin", action: () => notify(togglePin(track) ? `Pinned “${name}”` : `Unpinned “${name}”`, 2000) },
    { label: "Add to Playlist…", action: () => openPlaylistPicker(track, anchor) },
    "separator",
    { label: "Play", action: () => (ctx.play ? ctx.play() : void playTracks([track])), disabled: !playable },
    { label: "Play Next", action: () => void playNext(track), disabled: !playable },
    { label: "Play Later", action: () => void playLater(track), disabled: !playable },
    { label: "Start Radio", action: () => void startRadio(track), disabled: !hasCatalog },
    "separator",
    { label: "Properties", action: () => showProperties(track) },
    "separator",
    { label: "Go to Artist", action: () => void goToArtist(track, { clientX: anchor.x, clientY: anchor.y }) },
    { label: "Go to Album", action: () => void goTo(track, "album") },
    { label: "Go to Song", action: () => void goTo(track, "song") },
    "separator",
    inLibrary
      ? { label: "Remove from Library", danger: true, action: () => void removeLibrary(track) }
      : { label: "Add to Library", disabled: !hasCatalog, action: () => void addLibrary(track) },
    ...(ctx.playlist && canEdit(ctx.playlist)
      ? [{ label: "Remove from Playlist", danger: true, action: () => void removePlaylist(track, ctx.playlist!) } as MenuItem]
      : []),
  ];
}

/** Menu for several selected songs: every action applies to all of them. */
export function openTracksMenu(event: React.MouseEvent | MouseEvent, tracks: Resource[], ctx: { playlist?: Resource; onDone?: () => void } = {}): void {
  if (tracks.length === 1) return openTrackMenu(event, tracks[0], { playlist: ctx.playlist });
  if (tracks.every(isLocal)) return openLocalMenu(event, tracks);
  const anchor = { x: event.clientX, y: event.clientY };
  const n = tracks.length;
  const playable = tracks.filter(isPlayable);
  const notInLibrary = tracks.filter((t) => !libraryIdOf(t) && catalogIdOf(t));
  const items: MenuItem[] = [
    { label: `${n} songs selected`, disabled: true, action: () => {} },
    "separator",
    { label: "Add to Playlist…", action: () => openPlaylistPicker(tracks, anchor) },
    "separator",
    { label: "Play", action: () => void playTracks(playable, 0), disabled: !playable.length },
    { label: "Play Next", action: () => void queueMany(tracks, "playNext"), disabled: !playable.length },
    { label: "Play Later", action: () => void queueMany(tracks, "playLater"), disabled: !playable.length },
    "separator",
    { label: "Love All", action: () => void rateMany(tracks, 1) },
    { label: notInLibrary.length ? `Add ${notInLibrary.length} to Library` : "Add to Library", disabled: !notInLibrary.length, action: () => void addManyLibrary(notInLibrary) },
    ...(ctx.playlist && canEdit(ctx.playlist)
      ? [{ label: `Remove ${n} from Playlist`, danger: true, action: () => void removeManyPlaylist(tracks, ctx.playlist!, ctx.onDone) } as MenuItem]
      : []),
    "separator",
    { label: "Clear Selection", action: () => ctx.onDone?.() },
  ];
  openContextMenu(event, items);
}

async function rateMany(tracks: Resource[], value: Rating) {
  let ok = 0;
  for (const t of tracks) {
    try {
      await setRating(t, value);
      if (value !== -1) lastfmLove(t.attributes?.artistName ?? "", t.attributes?.name ?? "", value === 1);
      ok++;
    } catch {
      /* keep going */
    }
  }
  notify(ok === tracks.length ? `Loved ${ok} songs` : `Loved ${ok} of ${tracks.length} songs`, 2500);
}

async function addManyLibrary(tracks: Resource[]) {
  const ids = tracks.map(catalogIdOf).filter((x): x is string => !!x);
  try {
    for (let i = 0; i < ids.length; i += 100) await addToLibrary("songs", ids.slice(i, i + 100));
    notify(`Added ${ids.length} songs to your library`, 2500);
  } catch (err) {
    notify(`Couldn't add to library: ${errText(err)}`, 6000);
  }
}

async function removeManyPlaylist(tracks: Resource[], playlist: Resource, onDone?: () => void) {
  const pname = playlist.attributes?.name ?? "playlist";
  const ok = await confirmDialog({
    title: `Remove ${tracks.length} songs?`,
    message: <>They'll be removed from “{pname}”. They stay in your library.</>,
    confirmLabel: "Remove",
    danger: true,
  });
  if (!ok) return;
  try {
    await removeManyFromPlaylist(playlist.id, tracks);
    onDone?.();
    notify(`Removed ${tracks.length} songs from ${pname}`, 3000);
  } catch (err) {
    notify(`Couldn't remove all of them from ${pname}: ${errText(err)}`, 8000);
  }
}

/** Menu for local files. */
function openLocalMenu(event: React.MouseEvent | MouseEvent, tracks: Resource[], play?: () => void): void {
  const one = tracks.length === 1 ? tracks[0] : null;
  const playable = tracks.filter(isPlayable);
  const info = one ? localTrackById(one.id) : undefined;
  const items: MenuItem[] = [
    ...(tracks.length > 1 ? [{ label: `${tracks.length} files selected`, disabled: true, action: () => {} } as MenuItem, "separator" as const] : []),
    { label: "Play", action: () => (play ? play() : void playTracks(playable, 0, { context: "local" })), disabled: !playable.length },
    { label: "Play Next", action: () => void queueMany(playable, "playNext"), disabled: !playable.length },
    { label: "Play Later", action: () => void queueMany(playable, "playLater"), disabled: !playable.length },
    "separator",
    { label: tracks.length > 1 ? `Import ${tracks.length} to Apple Music` : "Import to Apple Music", action: () => void importToAppleMusic(tracks.map((t) => t.href!).filter(Boolean)) },
    ...(one?.href ? [{ label: "Show in Folder", action: () => native.local?.show(one.href!) } as MenuItem] : []),
    ...(info
      ? [
          "separator" as const,
          {
            label: "Properties",
            action: () =>
              openModal({
                title: "Properties",
                body: (
                  <dl className="props">
                    {(
                      [
                        ["Title", info.title],
                        ["Artist", info.artist],
                        ["Album", info.album],
                        ["Time", formatTime(info.duration)],
                        ["Format", qualityLabel(info)],
                        ["Codec", info.codec],
                        ["Sample rate", info.sampleRate ? `${info.sampleRate} Hz` : undefined],
                        ["Bit depth", info.bitsPerSample ? `${info.bitsPerSample}-bit` : undefined],
                        ["Bitrate", info.bitrate ? `${Math.round(info.bitrate / 1000)} kbps` : undefined],
                        ["Lossless", info.lossless ? "Yes" : "No"],
                        ["Plays in Orchard", info.playable ? "Yes" : "No (import it to Apple Music)"],
                        ["File", info.path],
                      ] as [string, string | undefined][]
                    )
                      .filter(([, v]) => v)
                      .map(([k, v]) => (
                        <div key={k} className="prop-row">
                          <dt>{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                  </dl>
                ),
              }),
          } as MenuItem,
        ]
      : []),
  ];
  openContextMenu(event, items);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function rate(track: Resource, value: Rating) {
  try {
    await setRating(track, value);
      if (value !== -1) lastfmLove(track.attributes?.artistName ?? "", track.attributes?.name ?? "", value === 1);
    notify(value === 1 ? "Loved" : value === -1 ? "You'll hear less of this" : "Rating removed", 2000);
  } catch (err) {
    notify(`Couldn't update rating: ${errText(err)}`, 6000);
  }
}

async function share(track: Resource) {
  const url = shareUrl(track);
  if (!url) return notify("This song has no Apple Music link.");
  try {
    await navigator.clipboard.writeText(url);
    notify("Link copied", 2000);
  } catch {
    notify(url, 8000);
  }
}

async function startRadio(track: Resource) {
  const id = catalogIdOf(track);
  if (!id) return;
  try {
    await playStation(`ra.${id}`);
  } catch (err) {
    notify(`Couldn't start radio: ${errText(err)}`, 6000);
  }
}

type Anchor = { clientX: number; clientY: number };

/**
 * Go to a song's artist. Songs with several artists (features) get a small
 * menu to pick one, like Cider.
 */
export async function goToArtist(track: Resource, anchor?: Anchor): Promise<void> {
  const at = anchor ? { clientX: anchor.clientX, clientY: anchor.clientY } : { clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 };
  try {
    const artists = await artistsOf(track);
    if (artists.length === 0) return notify("Couldn't find this artist.");
    if (artists.length === 1) return navigate({ name: "artist", id: artists[0].id });
    const names = splitArtistNames(track.attributes?.artistName);
    openContextMenu(
      { ...at, preventDefault() {} },
      artists.map((a, i) => ({
        label: a.attributes?.name ?? names[i] ?? `Artist ${i + 1}`,
        icon: <Mic size={15} />,
        action: () => navigate({ name: "artist", id: a.id }),
      }))
    );
  } catch (err) {
    notify(`Couldn't open it: ${errText(err)}`, 6000);
  }
}

/** "A, B & C feat. D" -> ["A", "B", "C", "D"] (labels if the API omits names). */
function splitArtistNames(s: string | undefined): string[] {
  return (s ?? "").split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\bwith\b)\s*/i).map((x) => x.trim()).filter(Boolean);
}
export const goToAlbum = (track: Resource) => goTo(track, "album");
export const goToSong = (track: Resource) => goTo(track, "song");

async function addLibrary(track: Resource) {
  const id = catalogIdOf(track);
  if (!id) return;
  try {
    await addToLibrary("songs", [id]);
    notify(`Added “${track.attributes?.name}” to your library`, 2500);
  } catch (err) {
    notify(`Couldn't add to library: ${errText(err)}`, 6000);
  }
}

async function goTo(track: Resource, where: "album" | "song") {
  try {
    {
      const album = await albumOf(track);
      if (!album) return notify("Couldn't find this album.");
      navigate(
        where === "song"
          ? { name: "album", id: album.id, highlight: catalogIdOf(track) ?? libraryIdOf(track) ?? track.id }
          : { name: "album", id: album.id }
      );
    }
  } catch (err) {
    notify(`Couldn't open it: ${errText(err)}`, 6000);
  }
}

async function removePlaylist(track: Resource, playlist: Resource) {
  const pname = playlist.attributes?.name ?? "playlist";
  try {
    await removeFromPlaylist(playlist.id, track);
    notify(`Removed “${track.attributes?.name}” from ${pname}`, 3000);
  } catch (err) {
    notify(`Couldn't remove from ${pname}: ${errText(err)}`, 8000);
  }
}

async function removeLibrary(track: Resource) {
  const ok = await confirmDialog({
    title: "Remove from Library?",
    message: (
      <>
        “{track.attributes?.name}” will be removed from your library and from all of your playlists.
      </>
    ),
    confirmLabel: "Remove",
    danger: true,
  });
  if (!ok) return;
  try {
    await removeSongFromLibrary(track);
    notify(`Removed “${track.attributes?.name}” from your library`, 3000);
  } catch (err) {
    notify(`Couldn't remove: ${errText(err)}`, 8000);
  }
}

function showProperties(track: Resource) {
  const a = track.attributes ?? {};
  const rows: [string, string | undefined][] = [
    ["Title", a.name],
    ["Artist", a.artistName],
    ["Album", a.albumName],
    ["Time", a.durationInMillis ? formatTime(a.durationInMillis / 1000) : undefined],
    ["Track", a.trackNumber ? `${a.trackNumber}${a.discNumber && a.discNumber > 1 ? ` (disc ${a.discNumber})` : ""}` : undefined],
    ["Genre", a.genreNames?.join(", ")],
    ["Release date", a.releaseDate],
    ["Added to library", a.dateAdded ? new Date(a.dateAdded).toLocaleString() : undefined],
    ["Explicit", a.contentRating === "explicit" ? "Yes" : "No"],
    ["Playable", isPlayable(track) ? "Yes" : "No — unavailable"],
    ["Library ID", libraryIdOf(track)],
    ["Catalog ID", catalogIdOf(track)],
    ["Link", shareUrl(track)],
  ];
  openModal({
    title: "Properties",
    body: (
      <dl className="props">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="prop-row">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
    ),
  });
}
