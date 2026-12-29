import type { PreviewLookup, PreviewSourceKind } from "../electron/api";

export const LYRICS_MODES = ["karaoke", "synced", "unsynced"] as const;
export type LyricsMode = (typeof LYRICS_MODES)[number];

export type {
  ArtistSource,
  CoverDownloadRequest,
  CoverDownloadResult,
  CoverEmbedResult,
  CoverQuality,
  CoverTarget,
  DownloadCompleteEvent,
  DownloadRequest,
  DownloadSnapshot,
  DownloadStage,
  DownloadTask,
  DownloadTaskStatus,
  FollowedArtist,
  MusicFolder,
  MusicFolderAddResult,
  MusicFolderRemoveResult,
  MusicFolderRescanResult,
  ReleaseFeed,
  ReleaseRecord,
  ReleaseTrack,
  ReleaseType,
  SpotifyLikedSnapshot,
  SpotifyLikedSource,
  SpotifyLikedTrack,
  SpotifyLikedTrackInput,
  SpotifyProfile,
  SpotifyArtistCacheEntry,
  SpotifyArtistSummary,
  SpotifyAlbumSummary,
  SpotifyCatalogTrack,
  SpotifyLinkInfo,
  SpotifyLinkKind,
  SpotifySearchCatalog,
  SpotifyArtistCatalog,
  SpotifyAlbumCatalog,
  PreviewLookup,
  PreviewPlaybackSource,
  PreviewSourceKind,
  DiscoverAnchor,
  DiscoverArtist,
  DiscoverFeedback,
  DiscoverFeedbackRequest,
  DiscoverPayload,
  DiscoverRadioMix,
  DiscoverRadioMixSummary,
  DiscoverRadioTrack,
  DiscoverSource,
  DiscoverTrack,
  TrackRadioRequest,
  TrackRadioTrack,
  TrackRadioResult,
  TrackFileDeleteResult,
  TrackIndexClearResult,
} from "../electron/api";

/** Accept persisted/legacy mode ids regardless of case or surrounding spaces. */
export function normalizeLyricsMode(value: unknown): LyricsMode | null {
  const id = String(value ?? "").trim().toLowerCase();
  return (LYRICS_MODES as readonly string[]).includes(id)
    ? (id as LyricsMode)
    : null;
}

export type AppView =
  | "library"
  | "player"
  | "karaoke"
  | "playlist"
  | "artist"
  | "album-detail"
  | "search"
  | "stats"
  | "releases"
  | "discover";
export type LibrarySection = "tracks" | "albums" | "artists" | "playlists";

export type NavigationEntry =
  | { type: "library"; section?: LibrarySection; query?: string }
  | { type: "artists" }
  | {
      type: "artist-detail";
      artistId: string;
      spotifyArtistId?: string;
      /** Album to reveal after the artist page mounts. */
      focusAlbumId?: string;
      focusAlbumTitle?: string;
    }
  | {
      type: "album-detail";
      albumId: string;
      artistName?: string;
      albumTitle?: string;
      coverUrl?: string | null;
      releaseDate?: string;
      totalTracks?: number;
      /** Track to reveal after the album tracklist mounts. */
      focusTrackId?: string;
      focusTrackTitle?: string;
    }
  | { type: "playlist"; playlistId: string }
  | { type: "now-playing" }
  | { type: "karaoke" }
  | { type: "stats" }
  | { type: "releases" }
  | { type: "discover" }
  | { type: "search"; query?: string };

export type RepeatMode = "off" | "all" | "one";

export interface Track {
  /** Local moodboard id, or `stream:<Spotify id>` for a virtual stream row. */
  id: number | string;
  path: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string | null;
  spotifyTrackId?: string | null;
  genre: string | null;
  year: number | null;
  trackNo: number | null;
  durationMs: number;
  format: string;
  bitrate: number | null;
  sampleRate: number | null;
  bitDepth: number | null;
  channels: number | null;
  fileSize: number;
  /** Physical file name, used by AIMP-style sorting. */
  fileName: string;
  /** File mtime on disk (ms since epoch). */
  modifiedAt: number;
  coverPath: string | null;
  coverFullPath: string | null;
  /**
   * Artwork URL used only for palette extraction. Kept pointing at the
   * pre-migration original so ambient accents do not shift; absent in old
   * libraries and ignored by old builds.
   */
  coverPalettePath?: string | null;
  hasEmbeddedLyrics: boolean;
  addedAt: number;

  /**
   * Virtual online stream. Its `path` is an expiring HTTPS media URL, never a
   * file on disk, and it must not touch local stats or library mutations.
   */
  isStream?: boolean;
  streamType?: "full" | "preview";
  streamSource?: PreviewSourceKind | null;
  streamExpiresAt?: number | null;
  /** Metadata used to re-resolve an expired URL or a queued lazy stream. */
  streamLookup?: PreviewLookup | null;
  /** Release bucket for the Save FLAC action. */
  streamReleaseId?: string;
  /** Spotify id, duplicated for stream rows without a local track record. */
  streamSpotifyId?: string;
  /** Track was appended by Track Radio / autoplay. */
  radioSource?: boolean;
}

/** One best matching lyric line from the library cache. */
export interface LyricsSearchResult {
  track: Track;
  source: string;
  synced: boolean;
  lineText: string;
  /** Timestamp of the line, or null for plain-text lyrics. */
  lineTimeMs: number | null;
  /** Offset of the first match inside lineText. */
  matchStart: number;
  matchLength: number;
  /** How many times the query appears in the chosen line. */
  matchCount: number;
}

export interface TrackStatsRecord {
  playCount: number;
  /** Actual listening time in seconds. */
  totalListenTime: number;
  lastPlayedTimestamp: number;
}

/**
 * Metadata snapshot stored for entries without a local file (full streams).
 * Keeps top charts and memories readable offline and after the catalog cache
 * expires.
 */
export interface TrackStatsMetadata {
  title: string;
  artist: string;
  album: string;
  albumArtist: string | null;
  coverUrl: string | null;
  spotifyTrackId: string | null;
  durationMs: number;
}

/** One local calendar day of listening, keyed by `YYYY-MM-DD`. */
export interface StatsDayRecord {
  /** Actual listening time on this day, in seconds. */
  listenTime: number;
  /** Credited plays on this day. */
  plays: number;
  /** Listening time per track path on this day, in seconds. */
  tracks: Record<string, number>;
}

export interface StatsData {
  version: 2;
  tracks: Record<string, TrackStatsRecord>;
  /** Track metadata snapshots keyed like `tracks` (for streamed tracks). */
  metadata: Record<string, TrackStatsMetadata>;
  /** Daily buckets for the activity heatmap and listening memories. */
  days: Record<string, StatsDayRecord>;
}

export interface StatsTrackEntry extends TrackStatsRecord {
  track: Track;
}

export interface ArtistGroup {
  name: string;
  trackCount: number;
  albumCount: number;
  coverUrl?: string;
  /** Track used to render the avatar and to derive a palette fallback. */
  coverTrack: Track;
  tracks: Track[];
}

export interface AlbumGroup {
  key: string;
  album: string;
  artist: string;
  trackCount: number;
  coverUrl?: string;
  coverTrack: Track;
  tracks: Track[];
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  trackPaths: string[];
  createdAt: number;
  updatedAt: number;
}

/** Reserved system playlist used by every heart button in the player. */
export const LIKED_PLAYLIST_ID = "liked-songs";
export const LIKED_PLAYLIST_NAME = "Liked Songs";
export const LIKED_PLAYLIST_DESCRIPTION = "Your favorite tracks";
export const LIKED_PLAYLIST_GRADIENT =
  "linear-gradient(135deg, #450af5, #8e8ee8)";

export function isLikedPlaylist(
  playlist: Pick<Playlist, "id"> | null | undefined,
): boolean {
  return playlist?.id === LIKED_PLAYLIST_ID;
}

export interface LyricWord {
  time: number;
  text: string;
  /** Author-provided word length in ms. Missing values fall back to 600 ms. */
  duration?: number;
  /**
   * True for word timings distributed by the player from line timestamps.
   * They are display-only and cannot mark where the vocals actually end.
   */
  estimated?: boolean;
  /**
   * This token continues the previous token without a word boundary. Spotify
   * and enhanced LRC can split one word into several syllable chunks; keeping
   * the flag lets the renderer animate them as one word.
   */
  partOfWord?: boolean;
  /** Romanized text for this token, when romanization is enabled. */
  romanized?: string;
}

export interface LyricLine {
  time: number;
  endTime: number;
  text: string;
  words: LyricWord[];
  /** Romanized text for the whole line, when romanization is enabled. */
  romanizedText?: string;
}

export interface LyricsPayload {
  trackId: number;
  source: string;
  synced: boolean;
  content: string;
  lineCount: number;
  instrumental: boolean;
}

export type LyricsStatus =
  | "idle"
  | "loading"
  | "ready"
  | "empty"
  | "instrumental"
  | "error";

export interface PlaybackSnapshot {
  path: string | null;
  positionMs: number;
  durationMs: number;
  paused: boolean;
  volume: number;
  eof: boolean;
}

export interface DiscordPresence {
  title: string;
  artist: string;
  album: string;
  artwork: string | null;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
}

export interface ScanProgress {
  current: number;
  total: number;
  file: string;
}

export interface ScanSummary {
  scanned: number;
  added: number;
  updated: number;
  errors: string[];
  durationMs: number;
}

export interface Palette {
  primary: string;
  secondary: string;
  glow: string;
  /** Cover art has no usable hue; use a neutral graphite/white treatment. */
  monochrome: boolean;
}
