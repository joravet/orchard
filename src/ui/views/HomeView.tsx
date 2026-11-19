import { libraryPlaylists, recentlyAdded, recentlyPlayed } from "../musickit/library";
import { useAsync } from "../lib/hooks";
import { CardGrid } from "../components/MediaCard";
import { ErrorState, Loading, PageTitle, Section } from "./common";

export function HomeView() {
  const { data, error, reload } = useAsync(async () => {
    const [played, added, playlists] = await Promise.allSettled([recentlyPlayed(), recentlyAdded(), libraryPlaylists()]);
    return {
      played: played.status === "fulfilled" ? played.value : [],
      added: added.status === "fulfilled" ? added.value : [],
      playlists: playlists.status === "fulfilled" ? playlists.value : [],
    };
  }, []);

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Loading />;

  return (
    <div className="page pad">
      <PageTitle>{greeting()}</PageTitle>
      {data.played.length > 0 && (
        <Section title="Recently Played">
          <CardGrid items={data.played} />
        </Section>
      )}
      {data.playlists.length > 0 && (
        <Section title="Your Playlists">
          <CardGrid items={data.playlists.slice(0, 12)} />
        </Section>
      )}
      {data.added.length > 0 && (
        <Section title="Recently Added">
          <CardGrid items={data.added} />
        </Section>
      )}
    </div>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Late night listening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
