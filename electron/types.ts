export interface TrackRecord {
  id: number;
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
  fileName: string;
  modifiedAt: number;
  coverPath: string | null;
  coverFullPath: string | null;
  /**
   * Optional artwork URL used for palette extraction only. Old libraries do
   * not have it; it lets migrated covers keep their exact pre-migration
   * accent colors without decoding a full-size file repeatedly.
   */
  coverPalettePath?: string | null;
  hasEmbeddedLyrics: boolean;
  addedAt: number;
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

/** Per-track karaoke calibration, keyed by the track's absolute path. */
export interface TrackDelayData {
  version: 1;
  offsets: Record<string, number>;
}

export interface CachedLyrics {
  source: string;
  synced: boolean;
  content: string;
  fetchedAt: number;
}

/** One best matching lyric line from the library cache. */
export interface LyricsSearchResult {
  track: TrackRecord;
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

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  trackPaths: string[];
  createdAt: number;
  updatedAt: number;
}

export interface LyricsPayload {
  trackId: number;
  source: string;
  synced: boolean;
  content: string;
  lineCount: number;
  instrumental: boolean;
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

export interface LibraryData {
  version: 1;
  tracks: TrackRecord[];
  /** Active source folders persisted with the library. */
  musicFolders: string[];
  lyrics: Record<string, CachedLyrics[]>;
  settings: Record<string, string>;
}

/** A persisted music source together with the tracks it currently owns. */
export interface MusicFolder {
  path: string;
  trackCount: number;
}

export interface MusicFolderAddResult {
  cancelled: boolean;
  alreadyExists: boolean;
  folders: MusicFolder[];
  summary: ScanSummary | null;
}

export interface MusicFolderRemoveResult {
  folders: MusicFolder[];
  removedTracks: number;
}

/** Result of deleting one library track's audio file from disk. */
export interface TrackFileDeleteResult {
  path: string;
  title: string;
  /** True when the record existed but the file was already gone. */
  fileMissing: boolean;
}

export interface MusicFolderRescanResult {
  folders: MusicFolder[];
  summary: ScanSummary | null;
}

/** Result of dropping the scanned track index without rescanning. */
export interface TrackIndexClearResult {
  folders: MusicFolder[];
  removedTracks: number;
}

export type ReleaseType = "single" | "album" | "ep";

export type ArtistSource = "library" | "manual" | "spotify";

export type SpotifyLikedSource = "web" | "partner" | "desktop" | "cache";

/**
 * Catalog metadata supplied when a track is liked from the app, so the local
 * liked-songs mirror can show it immediately instead of waiting for a sync.
 */
export interface SpotifyLikedTrackInput {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl: string | null;
  spotifyUrl: string;
  /** Local file path, used by the renderer's optimistic Liked Songs row. */
  localPath?: string | null;
}

/** Persisted artist profile used by cards and artist pages. */
export interface SpotifyArtistCacheEntry {
  id: string;
  name: string;
  imageUrl: string | null;
  genres: string[];
  followers: number;
  monthlyListeners: number;
  popularity: number;
  spotifyUrl: string;
  fetchedAt: number;
}

/** One track from the user's Spotify liked-songs collection. */
export interface SpotifyLikedTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl: string | null;
  spotifyUrl: string;
  addedAt: number;
  /** True when the track was matched to a file in the local library. */
  isDownloaded: boolean;
  localPath: string | null;
}

export interface SpotifyLikedSnapshot {
  version: 1;
  items: SpotifyLikedTrack[];
  total: number;
  downloaded: number;
  missing: number;
  fetchedAt: number | null;
  source: SpotifyLikedSource | null;
  warnings: string[];
  authenticated: boolean;
}

/** Signed-in Spotify account shown in Options → Providers. */
export interface SpotifyProfile {
  ok: boolean;
  id: string | null;
  displayName: string | null;
  product: string | null;
  source: "web" | "partner" | null;
  status: number | null;
  error: string | null;
  /** Non-fatal note, e.g. the public API was rate limited. */
  notice: string | null;
}

/** Artist metadata from Spotify's catalog, used by search and artist pages. */
export interface SpotifyArtistSummary {
  id: string;
  name: string;
  imageUrl: string | null;
  genres: string[];
  followers: number;
  monthlyListeners: number;
  popularity: number;
  spotifyUrl: string;
}

export interface SpotifyAlbumSummary {
  id: string;
  title: string;
  artist: string;
  artists: string[];
  releaseDate: string;
  releaseDatePrecision: "year" | "month" | "day";
  coverUrl: string | null;
  spotifyUrl: string;
  totalTracks: number;
  type: string;
}

export interface SpotifyCatalogTrack {
  id: string;
  title: string;
  artist: string;
  artists: string[];
  album: string;
  albumId: string | null;
  coverUrl: string | null;
  durationMs: number;
  trackNumber: number;
  spotifyUrl: string;
  /** Spotify total play count, when the partner query exposes it. */
  playcount?: number | null;
  /** Album release date when the partner payload carries one. */
  releaseDate?: string | null;
}

export type SpotifyLinkKind = "track" | "album" | "artist" | "playlist";

export interface SpotifyLinkInfo {
  kind: SpotifyLinkKind;
  id: string;
  url: string;
  title: string;
  subtitle: string;
  coverUrl: string | null;
}

export interface SpotifySearchCatalog {
  query: string;
  artists: SpotifyArtistSummary[];
  albums: SpotifyAlbumSummary[];
  tracks: SpotifyCatalogTrack[];
  warnings: string[];
  /** Present when the query was a Spotify link resolved to this catalog. */
  link?: SpotifyLinkInfo | null;
}

export interface SpotifyArtistCatalog {
  artist: SpotifyArtistSummary;
  topTracks: SpotifyCatalogTrack[];
  albums: SpotifyAlbumSummary[];
  /** Newest release from Spotify's DATE_DESC discography query. */
  latestRelease: SpotifyAlbumSummary | null;
  warnings: string[];
}

/** Full album page payload: metadata plus its Spotify tracklist. */
export interface SpotifyAlbumCatalog {
  album: SpotifyAlbumSummary;
  tracks: SpotifyCatalogTrack[];
  warnings: string[];
}

export type PreviewSourceKind =
  | "spotify"
  | "deezer"
  | "itunes"
  | "youtube"
  | "soundcloud";

/** Metadata used to resolve a preview or a direct full-track stream. */
export interface PreviewLookup {
  trackId?: string;
  title: string;
  artist: string;
  artists?: string[];
  album?: string;
  durationMs?: number;
  /** Spotify's own 30-second preview URL, when the catalog already has it. */
  previewUrl?: string | null;
  /** Bypass the main-process stream cache after a renderer playback failure. */
  force?: boolean;
}

export interface PreviewPlaybackSource {
  url: string;
  source: PreviewSourceKind;
  kind: "preview" | "full";
  /** Wall-clock expiry for provider URLs that are not permanent. */
  expiresAt: number | null;
}

export interface FollowedArtist {
  /** Spotify artist id. */
  id: string;
  /** Display name reported by Spotify. */
  name: string;
  /** Original local-library name that was followed manually. */
  localName: string | null;
  imageUrl: string | null;
  followedAt: number;
  manual: boolean;
  /** Why this artist is tracked. */
  source?: ArtistSource;
}

export interface ReleaseTrack {
  id: string;
  title: string;
  artist: string;
  trackNumber: number;
  durationMs: number;
  spotifyUrl: string;
  previewUrl: string | null;
  isDownloaded: boolean;
  filePath: string | null;
}

export interface ReleaseRecord {
  id: string;
  title: string;
  artist: string;
  artistId: string;
  artistUrl: string | null;
  releaseDate: string;
  releaseDatePrecision: "year" | "month" | "day";
  coverUrl: string | null;
  spotifyUrl: string;
  previewUrl: string | null;
  type: ReleaseType;
  tracks: ReleaseTrack[];
  isDownloaded: boolean;
}

export interface ReleaseFeed {
  version: 1;
  artists: FollowedArtist[];
  releases: ReleaseRecord[];
  lastSyncedAt: number | null;
  lastSyncWarnings: string[];
  authenticated: boolean;
}

export type DownloadTaskStatus =
  | "queued"
  | "downloading"
  | "completed"
  | "failed"
  | "cancelled"
  | "duplicate";

export type DownloadStage =
  | "queued"
  | "mornye"
  | "soulseek"
  | "deezer"
  | "bandcamp"
  | "soundcloud"
  | "youtube"
  | "cropping"
  | "done";

export interface DownloadRequest {
  releaseId: string;
  trackId: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  spotifyUrl: string;
}

export interface DownloadTask {
  id: string;
  releaseId: string;
  trackId: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  spotifyUrl: string;
  status: DownloadTaskStatus;
  stage: DownloadStage;
  source: string | null;
  percent: number;
  speed: string | null;
  message: string | null;
  startedAt: number | null;
  completedAt: number | null;
  filePath: string | null;
}

export interface DownloadSnapshot {
  tasks: DownloadTask[];
  activeCount: number;
  completedCount: number;
}

export interface DownloadCompleteEvent {
  snapshot: DownloadSnapshot;
  completed: DownloadTask[];
  failed: DownloadTask[];
  scan: ScanSummary | null;
  feed: ReleaseFeed;
}

/** Quality preset offered by the artwork context menu. */
export type CoverQuality = "max" | "spotify" | "deezer" | "640";

export interface CoverTarget {
  artist: string;
  album: string;
  year?: string | null;
  /** Current Spotify image URL, used for the 2000px CDN rewrite. */
  spotifyImageUrl?: string | null;
  spotifyAlbumId?: string | null;
  /**
   * Local cached artwork (`media://covers/?file=...`) used as a visual
   * reference so a loose search match cannot replace the album's art.
   */
  referenceCoverUrl?: string | null;
  /** Local library track to embed the resolved artwork into. */
  trackId?: number | null;
  /** Absolute file path of the local track (fallback identity). */
  trackPath?: string | null;
}

export interface CoverDownloadRequest {
  target: CoverTarget;
  quality: CoverQuality;
  /** Ask for a destination through the native save dialog. */
  saveAs?: boolean;
}

export interface CoverDownloadResult {
  canceled: boolean;
  path: string | null;
  displayPath: string | null;
  folder: string;
  width: number;
  height: number;
  source: string;
  bytes: number;
}

export interface CoverEmbedResult {
  trackId: number;
  coverPath: string | null;
  coverFullPath: string | null;
  width: number;
  height: number;
  source: string;
  bytes: number;
}

/* ------------------------------------------------------------------------- */
/* Discover                                                                   */
/* ------------------------------------------------------------------------- */

export type DiscoverSource =
  | "radio"
  | "spotify"
  | "collab"
  | "deep-cut"
  | "artist-top"
  | "stats"
  | "liked"
  | "recent"
  | "library";

/** One artist that shaped the taste profile. */
export interface DiscoverAnchor {
  name: string;
  weight: number;
  playSeconds: number;
  likedTracks: number;
  recentPlays: number;
  trackCount: number;
  sources: DiscoverSource[];
}

/** A scored recommendation row. */
export interface DiscoverTrack {
  /** Stable key used by React and the feedback file. */
  key: string;
  /** Spotify track id when the track came from the Spotify catalog. */
  id: string;
  title: string;
  artist: string;
  artists: string[];
  album: string;
  albumId: string | null;
  coverUrl: string | null;
  durationMs: number;
  spotifyUrl: string;
  playcount: number | null;
  releaseDate: string | null;
  reason: string;
  sources: DiscoverSource[];
  seedArtists: string[];
  /** Number of independent Spotify radio/mix seeds that surfaced this track. */
  overlapCount?: number;
  /** Component scores, all in the 0..1 range. */
  overlapScore: number;
  similarityScore: number;
  freshnessScore: number;
  /** 1 = deep underground, 0 = mainstream. */
  obscurityScore: number;
  /** Neutral score; the renderer applies the Familiar/Hidden slider. */
  score: number;
  downloadable: boolean;
  streamable: boolean;
}

/** One track inside a native Spotify radio mix. */
export interface DiscoverRadioTrack {
  id: string;
  title: string;
  artist: string;
  artists: string[];
  album: string;
  albumId: string | null;
  coverUrl: string | null;
  durationMs: number;
  spotifyUrl: string;
  releaseDate: string | null;
}

/** Compact radio-mix card stored in the Discover cache. */
export interface DiscoverRadioMixSummary {
  /** Spotify playlist id. */
  id: string;
  name: string;
  description: string;
  coverUrl: string | null;
  /** Anchor artist whose radio produced this mix. Empty for made-for-you. */
  seedArtist: string;
  /** Full playlist length, even when some tracks have no metadata yet. */
  trackCount: number;
  /** Native Spotify radio or the account's Made For You shelf. */
  kind: "radio" | "made-for-you";
  /** daily-mix, discover-weekly, release-radar or inspiredby-mix. */
  format?: string;
}

/** Fully resolved radio mix returned when the user plays a card. */
export interface DiscoverRadioMix extends DiscoverRadioMixSummary {
  tracks: DiscoverRadioTrack[];
}

export interface TrackRadioRequest {
  spotifyId?: string;
  title: string;
  artist: string;
  duration?: number;
  limit?: number;
  excludeKeys?: string[];
}

export interface TrackRadioTrack {
  key: string;
  spotifyId: string | null;
  title: string;
  artist: string;
  artists: string[];
  album: string;
  albumId: string | null;
  coverUrl: string | null;
  durationMs: number;
  localPath: string | null;
}

export interface TrackRadioResult {
  seedSpotifyId: string | null;
  tracks: TrackRadioTrack[];
  source: "spotify-radio" | "fallback";
}


/** A new artist card shown in the horizontal recommendation rail. */
export interface DiscoverArtist {
  key: string;
  id: string | null;
  name: string;
  imageUrl: string | null;
  reason: string;
  sources: DiscoverSource[];
  seedArtists: string[];
  similarityScore: number;
  score: number;
}

export interface DiscoverFeedback {
  version: 1;
  dislikedTrackKeys: string[];
  skippedTrackKeys: string[];
  updatedAt: number;
}

export interface DiscoverFeedbackRequest {
  action: "dislike" | "skip";
  trackKey: string;
  trackId?: string;
  title?: string;
  artist?: string;
}

export interface DiscoverPayload {
  version: 4;
  generatedAt: number;
  expiresAt: number;
  engines: string[];
  warnings: string[];
  anchors: DiscoverAnchor[];
  tracks: DiscoverTrack[];
  artists: DiscoverArtist[];
  deepCuts: DiscoverTrack[];
  mixes: DiscoverRadioMixSummary[];
  madeForYou: DiscoverRadioMixSummary[];
  stats: {
    localTracks: number;
    likedTracks: number;
    candidates: number;
  };
}
