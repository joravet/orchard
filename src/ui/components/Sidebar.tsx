import { useEffect, useState, type ReactNode } from "react";
import { loadSetting, saveSetting } from "../state/store";
import type { Resource } from "../musickit/types";
import { libraryStore, loadPlaylists, startIndexing } from "../state/membership";
import { playerStore, playTracks } from "../state/player";
import { pinStore, togglePin } from "../state/pins";
import { currentRoute, navigate, openTab, routeFor, routerStore, wantsNewTab, type Route } from "../state/router";
import { useStore, useStoreSelector } from "../state/store";
import { Marquee } from "./Marquee";
import { Artwork } from "./Artwork";
import { SearchBox } from "./TopBar";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { canDeletePlaylist, confirmDeletePlaylist } from "./playlistActions";
import { ChevronRight, FolderIcon, FriendsIcon, ListTodoIcon, Disc, Gear, Home, ListIcon, Mic, Note, Refresh, Sparkle, StatsIcon } from "./icons";
import { releasesStore, startReleaseSchedule, unseenCount } from "../state/releases";
import { openSettings, uiStore } from "../state/ui";
import { startCleanup, cleanupStore } from "../state/cleanup";
import { openCleanup } from "./CleanupReview";
import { loadStats } from "../state/stats";
import { loadSocial, socialStore } from "../state/social";
import { updateStore, updateWaiting } from "../state/update";

/** Reload the playlist list; a failure shows under Playlists (the last good list stays). */
const refreshPlaylists = () => void loadPlaylists().catch(() => {});

export function Sidebar() {
  const route = currentRoute(useStore(routerStore));
  const authorized = useStoreSelector(playerStore, (s) => s.authorized);
  const { playlists, error: playlistsError, refreshing: playlistsRefreshing } = useStore(libraryStore);
  const { pins } = useStore(pinStore);
  const toReview = useStoreSelector(cleanupStore, (s) => s.fresh);

  useEffect(() => {
    if (!authorized) return;
    refreshPlaylists();
    startCleanup();
    // Build the "which playlists is this song in" index in the background.
    const t = setTimeout(() => void startIndexing(), 4000);
    return () => clearTimeout(t);
  }, [authorized]);

  const [collapsed, setCollapsed] = useState<string[]>(() => loadSetting("sidebar.collapsed", []));
  const toggleSection = (key: string) =>
    setCollapsed((c) => {
      const next = c.includes(key) ? c.filter((k) => k !== key) : [...c, key];
      saveSetting("sidebar.collapsed", next);
      return next;
    });
  const open = (key: string) => !collapsed.includes(key);
  const label = (key: string, text: string, extra?: ReactNode) => (
    <div className="nav-label">
      <button className={`nav-section ${open(key) ? "open" : ""}`} onClick={() => toggleSection(key)} aria-expanded={open(key)}>
        {text}
        <ChevronRight size={13} />
      </button>
      {extra}
    </div>
  );

  const update = useStoreSelector(updateStore, (u) => updateWaiting(u));
  const openUpdates = () => {
    saveSetting("settings.category", "about");
    openSettings(true);
  };

  const releases = useStore(releasesStore);
  const newCount = unseenCount(releases);
  const { settingsOpen } = useStore(uiStore);

  useEffect(() => {
    if (authorized) startReleaseSchedule();
  }, [authorized]);

  // Friends in the background (Home's "Friends Are Listening To" and the requests badge).
  const pendingCount = useStoreSelector(socialStore, (s) => s.pending.length);
  useEffect(() => {
    if (!authorized) return;
    const t = setTimeout(() => void loadSocial(), 6000);
    return () => clearTimeout(t);
  }, [authorized]);

  // Keep a copy of the listening stats: Apple may drop a year once the next one starts.
  useEffect(() => {
    if (!authorized) return;
    const t = setTimeout(() => void loadStats(), 30_000);
    return () => clearTimeout(t);
  }, [authorized]);

  const item = (target: Route, label: string, icon: ReactNode, badge?: number) => {
    const active = JSON.stringify(route) === JSON.stringify(target);
    return (
      <button
        className={`nav-item ${active ? "active" : ""}`}
        onClick={(e) => navigate(target, { newTab: wantsNewTab(e) })}
        onAuxClick={(e) => e.button === 1 && openTab(target)}
        onContextMenu={(e) => openContextMenu(e, [{ label: "Open in New Tab", action: () => openTab(target) }])}
      >
        {icon}
        <Marquee>{label}</Marquee>
        {!!badge && <span className="nav-badge">{badge}</span>}
      </button>
    );
  };

  const openPin = (p: Resource) => {
    const r = routeFor(p);
    if (r) navigate(r);
    else void playTracks([p]);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <SearchBox />
      </div>
      <nav className="nav">
        {item({ name: "home" }, "Home", <Home />)}
        {item({ name: "new" }, "New", <Sparkle />, newCount)}
        {item({ name: "listen" }, "Listen List", <ListTodoIcon />)}
        {item({ name: "friends" }, "Friends", <FriendsIcon />, pendingCount)}
        {item({ name: "stats" }, "Stats", <StatsIcon />)}
        <div className="nav-scroll">
          {label("library", "Library")}
          {open("library") && (
            <>
              {item({ name: "songs" }, "Songs", <Note />)}
              {item({ name: "albums" }, "Albums", <Disc />)}
              {item({ name: "artists" }, "Artists", <Mic />)}
              {item({ name: "playlists" }, "Playlists", <ListIcon />)}
              {item({ name: "local" }, "Local Files", <FolderIcon />)}
            </>
          )}
          {pins.length > 0 && (
            <>
              {label("pins", "Pinned")}
              {open("pins") && pins.map((p) => (
                <button
                  key={p.id}
                  className="nav-item playlist"
                  onClick={() => openPin(p)}
                  onContextMenu={(e) => openContextMenu(e, [{ label: "Unpin", action: () => togglePin(p) }])}
                  title={[p.attributes?.name, p.attributes?.artistName].filter(Boolean).join(" · ")}
                >
                  <Artwork template={p.attributes?.artwork?.url} size={22} seed={p.attributes?.name} />
                  <Marquee>{p.attributes?.name}</Marquee>
                </button>
              ))}
            </>
          )}
          {label(
            "playlists",
            "Playlists",
            <button className="icon-btn tiny" onClick={refreshPlaylists} title="Refresh playlists" aria-label="Refresh playlists">
              <Refresh size={13} />
            </button>
          )}
          {open("playlists") && playlists.map((p) => {
            const active = route.name === "playlist" && route.id === p.id;
            return (
              <button
                key={p.id}
                className={`nav-item playlist ${active ? "active" : ""}`}
                onClick={(e) => navigate({ name: "playlist", id: p.id }, { newTab: wantsNewTab(e) })}
                onAuxClick={(e) => e.button === 1 && openTab({ name: "playlist", id: p.id })}
                onContextMenu={(e) =>
                  openContextMenu(e, [
                    { label: "Open in New Tab", action: () => openTab({ name: "playlist", id: p.id }) },
                    { label: pinStore.get().pins.some((x) => x.id === p.id) ? "Unpin" : "Pin", action: () => togglePin(p) },
                    ...(canDeletePlaylist(p)
                      ? ([{ label: "Clean Up…", action: () => openCleanup(p) }, "separator", { label: "Delete Playlist…", danger: true, action: () => void confirmDeletePlaylist(p) }] as MenuItem[])
                      : []),
                  ])
                }
                title={p.attributes?.name}
              >
                <Artwork template={p.attributes?.artwork?.url} size={22} seed={p.attributes?.name} />
                <Marquee>{p.attributes?.name}</Marquee>
                {toReview[p.id] && <span className="nav-dot" role="img" aria-label="Has songs to review" title="Has songs to review: duplicate, unavailable or often skipped" />}
              </button>
            );
          })}
          {open("playlists") && playlistsError && (
            <div className="nav-error" role="status">
              <span>
                {playlists.length ? "Couldn't refresh your playlists" : "Couldn't load your playlists"} ({playlistsError.replace(/: \/v1\/.*$/, "")}).
              </span>
              <button className="btn small-btn" onClick={refreshPlaylists} disabled={playlistsRefreshing}>
                {playlistsRefreshing ? "Trying…" : "Try again"}
              </button>
            </div>
          )}
        </div>
      </nav>
      <div className="sidebar-foot">
        {update && (
          <button className="nav-item update-hint" onClick={openUpdates}>
            <Refresh />
            <Marquee>{update}</Marquee>
          </button>
        )}
        <button className={`nav-item ${settingsOpen ? "active" : ""}`} onClick={() => openSettings(!settingsOpen)}>
          <Gear />
          <Marquee>Settings</Marquee>
        </button>
      </div>
    </aside>
  );
}
