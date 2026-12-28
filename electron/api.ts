import type {
  LyricsPayload,
  LyricsSearchResult,
  MusicFolder,
  MusicFolderAddResult,
  MusicFolderRemoveResult,
  MusicFolderRescanResult,
  Playlist,
  ScanProgress,
  ScanSummary,
  TrackFileDeleteResult,
  TrackIndexClearResult,
  TrackRecord,
} from "./types";

export type {
  LyricsPayload,
  LyricsSearchResult,
  MusicFolder,
  MusicFolderAddResult,
  MusicFolderRemoveResult,
  MusicFolderRescanResult,
  Playlist,
  ScanProgress,
  ScanSummary,
  TrackFileDeleteResult,
  TrackIndexClearResult,
  TrackRecord,
};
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
} from "./types";

export interface SpotifyAuthStatus {
  authenticated: boolean;
  hasSpDc: boolean;
  hasSpKey: boolean;
}

export interface SpotifyAuthResult {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  spDc?: string;
  spKey?: string;
}

export interface ElectronAPI {
  isElectron: true;
  invoke<T = unknown>(channel: string, payload?: unknown): Promise<T>;
  on<T = unknown>(channel: string, listener: (payload: T) => void): () => void;
  selectFolder(): Promise<string | null>;
  window: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    onMaximized(listener: (maximized: boolean) => void): () => void;
    resizeStart(direction: string): Promise<void>;
    resizeEnd(): Promise<void>;
  };
}
