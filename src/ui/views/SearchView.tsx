import { searchAll } from "../musickit/catalog";
import { useAsync } from "../lib/hooks";
import { Shelf } from "../components/MediaCard";
import { TrackList } from "../components/TrackList";
import { ErrorState, Loading, PageTitle, Section } from "./common";

export function SearchView({ term }: { term: string }) {
  const { data, error, reload } = useAsync(() => searchAll(term), [term]);
  if (!term.trim()) return <div className="empty">Search Apple Music and your library.</div>;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Loading />;

  const nothing = Object.values(data).every((list) => list.length === 0);
  return (
    <div className="page">
      <div className="pad-x">
        <PageTitle>Results for “{term}”</PageTitle>
      </div>
      {nothing && <div className="empty">No results.</div>}
      <div className="pad-x">
        <Shelf title="Top Results" items={data.top} />
        <Shelf title="Artists" items={data.artists} />
      </div>
      {data.songs.length > 0 && (
        <Section title="Songs">
          <TrackList tracks={data.songs} />
        </Section>
      )}
      <div className="pad-x">
        <Shelf title="Albums" items={data.albums} />
        <Shelf title="Playlists" items={data.playlists} />
        <Shelf title="Your Playlists" items={data.libraryPlaylists} />
      </div>
      {data.librarySongs.length > 0 && (
        <Section title="In Your Library">
          <TrackList tracks={data.librarySongs} />
        </Section>
      )}
    </div>
  );
}
