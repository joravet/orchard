/** Deleting a playlist: confirmation, the API call, and tidying up afterwards. */
import type { Resource } from "../musickit/types";
import { deleteLibraryPlaylist } from "../musickit/edit";
import { canEdit, libraryStore } from "../state/membership";
import { notify } from "../state/player";
import { pinStore, togglePin } from "../state/pins";
import { currentRoute, navigate, routerStore } from "../state/router";
import { releasesStore } from "../state/releases";
import { confirmDialog } from "./Modal";

export const canDeletePlaylist = (p: Resource | undefined) => canEdit(p);

export async function confirmDeletePlaylist(p: Resource): Promise<void> {
  const name = p.attributes?.name ?? "this playlist";
  const isNewList = releasesStore.get().config.playlistId === p.id;
  const ok = await confirmDialog({
    title: "Delete playlist?",
    message: (
      <>
        <strong>“{name}”</strong> will be deleted from your Apple Music library on all your devices. The songs stay in your library. This can't be undone.
        {isNewList ? " It's also the playlist Orchard's New tab follows, so you'll need to pick another one there." : ""}
      </>
    ),
    confirmLabel: "Delete playlist",
    danger: true,
  });
  if (!ok) return;
  try {
    await deleteLibraryPlaylist(p.id);
  } catch (err) {
    const status = (err as { status?: number }).status;
    notify(
      status === 401 || status === 403
        ? `Apple Music didn't allow deleting “${name}”. You can delete it in the Apple Music app instead.`
        : `Couldn't delete “${name}”: ${err instanceof Error ? err.message : String(err)}`,
      8000
    );
    return;
  }
  libraryStore.set({ playlists: libraryStore.get().playlists.filter((x) => x.id !== p.id) });
  if (pinStore.get().pins.some((x) => x.id === p.id)) togglePin(p);
  const route = currentRoute(routerStore.get());
  if (route.name === "playlist" && route.id === p.id) navigate({ name: "home" });
  notify(`Deleted “${name}”`, 3000);
}
