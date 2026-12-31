import { useEffect, useRef } from "react";
import { ScrollContext } from "./lib/hooks";
import { dismissNotice, playerStore, restoreSession, signIn } from "./state/player";
import { loadLocal } from "./state/local";
import { startDesktop } from "./state/desktop";
import { startLastfm } from "./state/lastfm";
import { startPlays } from "./state/plays";
import { currentRoute, routerStore, savedScroll, saveScroll, type Route } from "./state/router";
import { useStore, useStoreSelector } from "./state/store";
import { ContextMenuHost } from "./components/ContextMenu";
import { ModalHost } from "./components/Modal";
import { FullPlayer, MiniPlayer } from "./components/NowPlayingViews";
import { LyricsPanel } from "./components/Lyrics";
import { toggleQueue, uiStore } from "./state/ui";
import { PlaylistPickerHost } from "./components/PlaylistPicker";
import { PlayerBar } from "./components/PlayerBar";
import { PanelResizer } from "./components/PanelResizer";
import { SettingsOverlay } from "./components/SettingsOverlay";
import { QueuePanel } from "./components/QueuePanel";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ArtistView, ArtistViewPage } from "./views/ArtistView";
import { LibraryArtistsView } from "./views/ArtistsView";
import { CollectionView } from "./views/CollectionView";
import { HomeView } from "./views/HomeView";
import {
  LibraryAlbumsView,
  LibraryPlaylistsView,
  LibrarySongsView,
} from "./views/LibraryViews";
import { SearchView } from "./views/SearchView";
import { SettingsView } from "./views/SettingsView";
import { NewView } from "./views/NewView";
import { LocalView } from "./views/LocalView";
import { ListenView } from "./views/ListenView";
import { StatsView } from "./views/StatsView";
import { FriendsView, FriendView } from "./views/FriendsView";
import { DropZone } from "./components/DropZone";
import { Loading } from "./views/common";
import { isMac, isWindows } from "./native";
import { appearanceStore, startAmbient } from "./state/ambient";

export function App({ bootError }: { bootError?: string }) {
  const { ready, authorized, notice } = useStoreSelector(playerStore, (s) => ({ ready: s.ready, authorized: s.authorized, notice: s.notice }));
  const route = currentRoute(useStore(routerStore));
  const scrollRef = useRef<HTMLDivElement>(null);
  const { queueOpen, lyricsOpen, fullPlayer, mini, sidebarOpen, panelWidth, settingsOpen } = useStore(uiStore);

  const { action } = useStore(routerStore);
  const look = useStore(appearanceStore);
  useEffect(() => startAmbient(), []);
  useEffect(() => {
    if (!ready || !authorized) return;
    startDesktop();
    startLastfm();
    startPlays();
    void restoreSession();
    // Local library in the background: also supplies covers for imported songs.
    const t = setTimeout(() => void loadLocal(), 3000);
    return () => clearTimeout(t);
  }, [ready, authorized]);

  // Remember how far down each page was scrolled...
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        saveScroll(route, el.scrollTop);
        // The top bar floats over the page; give it a backdrop once content scrolls under it.
        el.parentElement?.classList.toggle("scrolled", el.scrollTop > 4);
      });
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
    };
  }, [route, ready, authorized]);

  // ...and put it back on Back/Forward. New pages start at the top. Content
  // (e.g. a big playlist) may still be loading, so keep trying briefly until
  // the page is tall enough to scroll that far.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = action === "back" || action === "forward" || action === "tab" ? savedScroll(route) ?? 0 : 0;
    el.scrollTop = target;
    if (!target) return;
    const started = performance.now();
    let frame = 0;
    const attempt = () => {
      if (Math.abs(el.scrollTop - target) < 2) {
        // Reached it; hold briefly in case late content shifts the layout.
        if (performance.now() - started > 400) return;
      } else if (el.scrollHeight - el.clientHeight >= target) {
        el.scrollTop = target;
      }
      if (performance.now() - started < 4000) frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    const stop = () => cancelAnimationFrame(frame);
    // If you start scrolling yourself, stop fighting you.
    el.addEventListener("wheel", stop, { once: true, passive: true });
    el.addEventListener("pointerdown", stop, { once: true });
    return () => {
      stop();
      el.removeEventListener("wheel", stop);
      el.removeEventListener("pointerdown", stop);
    };
  }, [route, action]);


  const platformClass = isWindows ? "is-win" : isMac ? "is-mac" : "is-linux";

  if (bootError) {
    return (
      <div className={`app-center ${platformClass}`}>
        <div className="drag-strip" />
        <div className="signin">
          <h1>Couldn't connect to Apple Music</h1>
          <p className="muted">{bootError}</p>
          <button className="btn btn-primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className={`app-center ${platformClass}`}>
        <div className="drag-strip" />
        <Loading label="Connecting to Apple Music…" />
      </div>
    );
  }

  if (!authorized) {
    return (
      <div className={`app-center ${platformClass}`}>
        <div className="drag-strip" />
        <div className="signin">
          <div className="brand big">
            <span className="brand-dot" />
            Orchard
          </div>
          <p className="muted">Sign in with the Apple ID that has your Apple Music subscription.</p>
          <button className="btn btn-primary" onClick={() => void signIn()}>
            Sign in with Apple
          </button>
          <p className="muted small">Sign-in happens in Apple's own window. Orchard never sees your password.</p>
        </div>
        <ContextMenuHost />
      </div>
    );
  }

  if (mini) {
    return (
      <div className={`app-mini ${platformClass}`}>
        <MiniPlayer />
        {notice && <div className="toast mini-toast">{notice}</div>}
      </div>
    );
  }

  return (
    <ScrollContext.Provider value={scrollRef}>
      <div
        className={`app ${platformClass} ${queueOpen || lyricsOpen ? "queue-open" : ""} ${sidebarOpen ? "" : "sidebar-closed"} density-${look.settings.density} ${look.settings.heroBlur ? "hero-blur" : ""}`}
        style={{ "--amb-a": look.a, "--amb-b": look.b, "--amb-o": look.settings.ambient ? look.settings.intensity : 0, "--panel-w": `${panelWidth}px` } as React.CSSProperties}
      >
        <div className="ambient" aria-hidden>
          <i className="amb-a" />
          <i className="amb-b" />
        </div>
        {sidebarOpen && <Sidebar />}
        <main className="main">
          <TopBar queueOpen={queueOpen} onToggleQueue={() => toggleQueue()} />
          <div className="scroll" ref={scrollRef}>
            <RouteView route={route} />
          </div>
          <PlayerBar />
          {/* Inside the content panel so it centers over the page, not the window. */}
          {notice && (
            <div className="toast" onClick={dismissNotice} title="Click to dismiss" key={notice}>
              {notice}
            </div>
          )}
        </main>
        {(queueOpen || lyricsOpen) && <PanelResizer />}
        {queueOpen && <QueuePanel onClose={() => toggleQueue(false)} />}
        {lyricsOpen && <LyricsPanel />}
        <ContextMenuHost />
        {fullPlayer && <FullPlayer />}
        <PlaylistPickerHost />
        <DropZone />
        {settingsOpen && <SettingsOverlay />}
        <ModalHost />
      </div>
    </ScrollContext.Provider>
  );
}

function RouteView({ route }: { route: Route }) {
  switch (route.name) {
    case "home":
      return <HomeView />;
    case "search":
      return <SearchView key={route.term} term={route.term} />;
    case "playlist":
      return <CollectionView key={route.id} kind="playlist" id={route.id} />;
    case "album":
      return <CollectionView key={route.id} kind="album" id={route.id} highlight={route.highlight} />;
    case "artist":
      return <ArtistView key={route.id} id={route.id} />;
    case "artistView":
      return <ArtistViewPage key={`${route.id}-${route.view}`} id={route.id} view={route.view} title={route.title} />;
    case "songs":
      return <LibrarySongsView />;
    case "albums":
      return <LibraryAlbumsView />;
    case "artists":
      return <LibraryArtistsView />;
    case "playlists":
      return <LibraryPlaylistsView />;
    case "settings":
      return <SettingsView />;
    case "new":
      return <NewView />;
    case "local":
      return <LocalView />;
    case "listen":
      return <ListenView />;
    case "stats":
      return <StatsView />;
    case "friends":
      return <FriendsView />;
    case "friend":
      return <FriendView key={route.id} id={route.id} />;
  }
}
