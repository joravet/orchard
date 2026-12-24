/**
 * Minimal typings for the parts of MusicKit JS v3 (as configured by
 * music.apple.com) that Orchard uses. Kept loose on purpose: Apple doesn't
 * publish stable typings and the web player's build changes over time.
 */

export type Artwork = {
  url: string;
  width?: number;
  height?: number;
  bgColor?: string;
  textColor1?: string;
  textColor2?: string;
};

export type PlayParams = {
  id: string;
  kind: string;
  isLibrary?: boolean;
  catalogId?: string;
  globalId?: string;
  reporting?: boolean;
};

export type ResourceAttributes = {
  name?: string;
  artistName?: string;
  albumName?: string;
  curatorName?: string;
  artwork?: Artwork;
  durationInMillis?: number;
  playParams?: PlayParams;
  trackNumber?: number;
  discNumber?: number;
  trackCount?: number;
  contentRating?: string;
  releaseDate?: string;
  dateAdded?: string;
  genreNames?: string[];
  description?: { standard?: string; short?: string };
  editorialNotes?: { standard?: string; short?: string };
  url?: string;
  canEdit?: boolean;
  isChart?: boolean;
  hasLyrics?: boolean;
  isSingle?: boolean;
  isComplete?: boolean;
  recordLabel?: string;
  copyright?: string;
  artistBio?: string;
  origin?: string;
  bornOrFormed?: string;
  editorialArtwork?: Record<string, Artwork | undefined>;
  lastModifiedDate?: string;
};

export type Relationship = { data: Resource[]; next?: string; href?: string };

export type Resource = {
  id: string;
  type: string;
  href?: string;
  attributes?: ResourceAttributes;
  relationships?: Record<string, Relationship | undefined>;
  views?: Record<string, { attributes?: { title?: string }; data: Resource[]; next?: string } | undefined>;
  /** Orchard-only: a song we added locally whose real playlist entry we haven't read back yet. */
  orchardPending?: boolean;
};

export type ApiPage = {
  data?: Resource[];
  next?: string;
  results?: Record<string, { data: Resource[]; next?: string } | undefined>;
  meta?: { total?: number };
};

export interface MKMediaItem {
  id: string;
  type?: string;
  title?: string;
  artistName?: string;
  albumName?: string;
  artworkURL?: string;
  artwork?: Artwork;
  playbackDuration?: number;
  isPlayable?: boolean;
  attributes?: ResourceAttributes;
  container?: { id?: string; type?: string; name?: string };
  /** Local files (Orchard's own queue): the path. */
  href?: string;
}

export interface MKQueue {
  items: MKMediaItem[];
  position: number;
  length: number;
  isEmpty?: boolean;
}

export interface MusicKitInstance {
  isAuthorized: boolean;
  storefrontId?: string;
  storefrontCountryCode?: string;
  playbackState: number;
  isPlaying: boolean;
  currentPlaybackTime: number;
  currentPlaybackDuration: number;
  nowPlayingItem?: MKMediaItem | null;
  nowPlayingItemIndex?: number;
  queue: MKQueue;
  shuffleMode: number;
  repeatMode: number;
  volume: number;
  api: {
    music(path: string, params?: Record<string, unknown>, options?: Record<string, unknown>): Promise<{ data: ApiPage }>;
  };
  authorize(): Promise<string | void>;
  unauthorize(): Promise<void>;
  setQueue(options: Record<string, unknown>): Promise<unknown>;
  play(): Promise<void>;
  pause(): void | Promise<void>;
  stop(): void | Promise<void>;
  skipToNextItem(): Promise<void>;
  skipToPreviousItem(): Promise<void>;
  seekToTime(time: number): Promise<void>;
  changeToMediaAtIndex(index: number): Promise<void>;
  playNext(options: Record<string, unknown>): Promise<unknown>;
  playLater(options: Record<string, unknown>): Promise<unknown>;
  addEventListener(name: string, cb: (event: unknown) => void): void;
  removeEventListener(name: string, cb: (event: unknown) => void): void;
}

/** MusicKit.PlaybackStates */
export const PlaybackState = {
  none: 0,
  loading: 1,
  playing: 2,
  paused: 3,
  stopped: 4,
  ended: 5,
  seeking: 6,
  waiting: 8,
  stalled: 9,
  completed: 10,
} as const;

/** MusicKit.PlayerRepeatMode */
export const RepeatMode = { none: 0, one: 1, all: 2 } as const;
