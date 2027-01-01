import { create } from "zustand";
import type {
  AppView,
  DownloadTask,
  LibrarySection,
  LyricsMode,
  LyricsStatus,
  LyricLine,
  MusicFolderAddResult,
  MusicFolderRemoveResult,
  MusicFolderRescanResult,
  NavigationEntry,
  PlaybackSnapshot,
  RepeatMode,
  ScanProgress,
  SpotifyAlbumSummary,
  Track,
  TrackIndexClearResult,
  TrackRadioResult,
  TrackStatsMetadata,
} from "@/types";
import { normalizeLyricsMode } from "@/types";
import { trackIdentityKey } from "../../shared/trackKey";
import { backend } from "@/lib/api";
import { ensureWordTimings, parseLrc, parsePlainLyrics } from "@/lib/lrc";
import {
  getPersistedSetting,
  onPersistedSettingsLoaded,
  PERSISTED_KEYS,
  setPersistedSetting,
} from "@/lib/persistedSettings";
import { resolveStreamTrack } from "@/lib/streamTrack";
import { useSettingsStore } from "@/store/settingsStore";
import { useSpotifyLikedStore } from "@/store/spotifyLikedStore";
import { useToastStore } from "@/store/toastStore";

let lyricsRequest = 0;
let lyricsFocusToken = 0;
/** Invalidates in-flight stream lookups when another track is selected. */
let playRequest = 0;
let lyricsDebounce: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | null = null;
let initialized = false;

const LYRICS_DEBOUNCE_MS = 350;

/** Prevents the 100 ms clock from starting the same crossfade twice. */
let crossfadeArmedFor: string | null = null;

/** A play is credited after 25 seconds or when the track reaches its end. */
const PLAY_CREDIT_THRESHOLD_MS = 25_000;
/** Persist the tail of a long listening session without over-counting plays. */
const STATS_FLUSH_INTERVAL_MS = 30_000;

interface ListeningSession {
  /** Local path or stable stream key (`spotify:<id>` / normalized fallback). */
  key: string;
  /** Metadata snapshot sent once for streamed tracks without a local file. */
  metadata: TrackStatsMetadata | null;
  listenedMs: number;
  recordedMs: number;
  lastPositionMs: number;
  counted: boolean;
}

let listeningSession: ListeningSession | null = null;

/** Only local files and full streams are credited; 30s previews are ignored. */
function isTrackedListening(track: Track | null | undefined): track is Track {
  return Boolean(track && (!track.isStream || track.streamType === "full"));
}

function streamStatsMetadata(track: Track): TrackStatsMetadata {
  const spotifyId =
    track.streamSpotifyId?.trim() || track.spotifyTrackId?.trim() || null;
  return {
    title: track.title,
    artist: track.artist,
    album: track.album || "",
    albumArtist: track.albumArtist ?? null,
    coverUrl: track.coverFullPath ?? track.coverPath ?? null,
    spotifyTrackId: spotifyId,
    durationMs: track.durationMs,
  };
}

/**
 * If a full stream belongs to a track that is already in the local library,
 * write its history under that track's path so both play modes share one
 * record. History recorded before the local copy appeared is merged by
 * `spotifyTrackId` when Stats is rendered.
 */
function listeningTargetForTrack(track: Track): {
  key: string;
  metadata: TrackStatsMetadata | null;
} {
  if (!track.isStream) return { key: track.path, metadata: null };
  const spotifyId =
    track.streamSpotifyId?.trim() || track.spotifyTrackId?.trim();
  const local = spotifyId
    ? usePlayerStore
        .getState()
        .tracks.find(
          (item) => !item.isStream && item.spotifyTrackId === spotifyId,
        )
    : undefined;
  if (local) return { key: local.path, metadata: null };
  return { key: trackRadioKey(track), metadata: streamStatsMetadata(track) };
}

function recordSessionTime(session: ListeningSession): void {
  if (session.counted) {
    const remaining = session.listenedMs - session.recordedMs;
    if (remaining >= STATS_FLUSH_INTERVAL_MS) {
      session.recordedMs = session.listenedMs;
      void backend
        .addListenTime(session.key, remaining / 1000)
        .catch(() => undefined);
    }
    return;
  }

  if (session.listenedMs < PLAY_CREDIT_THRESHOLD_MS) return;
  session.counted = true;
  session.recordedMs = session.listenedMs;
  void backend
    .trackPlayed(
      session.key,
      session.listenedMs / 1000,
      session.metadata ?? undefined,
    )
    .catch(() => undefined);
}

function beginListeningSession(track: Track, positionMs: number): void {
  const target = listeningTargetForTrack(track);
  listeningSession = {
    key: target.key,
    metadata: target.metadata,
    listenedMs: 0,
    recordedMs: 0,
    lastPositionMs: Math.max(0, positionMs),
    counted: false,
  };
}

function finalizeListeningSession(ended: boolean): void {
  const session = listeningSession;
  if (!session) return;
  listeningSession = null;

  if (session.counted) {
    // Always flush the tail when the track is switched, even if the periodic
    // 30 second flush has not fired yet.
    const remaining = session.listenedMs - session.recordedMs;
    if (remaining >= 100) {
      void backend
        .addListenTime(session.key, remaining / 1000)
        .catch(() => undefined);
    }
    return;
  }

  if (ended || session.listenedMs >= PLAY_CREDIT_THRESHOLD_MS) {
    void backend
      .trackPlayed(
        session.key,
        session.listenedMs / 1000,
        session.metadata ?? undefined,
      )
      .catch(() => undefined);
  }
}

/**
 * Turn the 100 ms playback clock into wall-clock listening time. Seek jumps and
 * paused snapshots are ignored, so stats only reflect time actually heard.
 */
function noteListeningSnapshot(
  snapshot: PlaybackSnapshot,
  track: Track,
): void {
  const target = listeningTargetForTrack(track);
  const existing = listeningSession;
  if (!existing) {
    beginListeningSession(track, snapshot.positionMs);
    return;
  }
  if (existing.key !== target.key) {
    // Keep the running stream session if its local copy appeared mid-play;
    // the display layer still merges both records by spotifyTrackId.
    const spotifyId = track.isStream
      ? track.streamSpotifyId?.trim() || track.spotifyTrackId?.trim()
      : "";
    const sameStream =
      Boolean(spotifyId) && existing.metadata?.spotifyTrackId === spotifyId;
    if (!sameStream) {
      beginListeningSession(track, snapshot.positionMs);
      return;
    }
  }

  const session = existing;
  const delta = snapshot.positionMs - session.lastPositionMs;
  session.lastPositionMs = Math.max(0, snapshot.positionMs);
  if (snapshot.paused || snapshot.eof) {
    // Pausing is not the end of the session, but the tail heard so far should
    // still survive an app quit while the player sits idle.
    if (session.counted) {
      const remaining = session.listenedMs - session.recordedMs;
      if (remaining >= 100) {
        session.recordedMs = session.listenedMs;
        void backend
          .addListenTime(session.key, remaining / 1000)
          .catch(() => undefined);
      }
    }
    return;
  }
  if (delta > 0 && delta <= 2_000) session.listenedMs += delta;

  if (!session.counted && session.listenedMs >= PLAY_CREDIT_THRESHOLD_MS) {
    recordSessionTime(session);
    return;
  }
  if (session.counted) {
    recordSessionTime(session);
  }
}

/**
 * Pick the highest-priority enabled display mode that the loaded lyrics can
 * actually support. Line-synced lyrics always get word timings (real or
 * estimated), so karaoke is available for every synced track.
 */
function pickAutoMode(lines: LyricLine[]): LyricsMode {
  const hasLineTimings = lines.some(
    (line) => Number.isFinite(line.time) && line.text.trim().length > 0,
  );
  if (!hasLineTimings) return "unsynced";

  const priority = useSettingsStore
    .getState()
    .syncModes.filter((mode) => mode.enabled)
    .map((mode) => normalizeLyricsMode(mode.id))
    .filter((mode): mode is LyricsMode => mode !== null);

  // Walk the user's list in order. Unsynced never wins while timings exist,
  // because karaoke can always estimate word timings from line timings.
  for (const mode of priority) {
    if (mode === "karaoke" || mode === "synced") return mode;
  }

  // All synced-capable modes disabled/no priority: keep the richer view.
  return "karaoke";
}

function cancelLyricsDebounce(): void {
  if (!lyricsDebounce) return;
  clearTimeout(lyricsDebounce.timer);
  lyricsDebounce.resolve();
  lyricsDebounce = null;
}

/**
 * Wait before hitting the providers. Fast track switching only fetches lyrics
 * for the track the user actually stops on.
 */
function waitForLyricsDebounce(): Promise<void> {
  cancelLyricsDebounce();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (lyricsDebounce?.timer === timer) lyricsDebounce = null;
      resolve();
    }, LYRICS_DEBOUNCE_MS);
    lyricsDebounce = { timer, resolve };
  });
}

/** Target line from the global lyrics search. */
export interface LyricsFocusTarget {
  trackId: number | string;
  query: string;
  lineText: string;
  lineTimeMs: number | null;
  /**
   * The player already started at lineTimeMs, so the lyrics viewer must not
   * seek again. A second seek flushes the decoder and audibly jumps.
   */
  startedAtLine?: boolean;
}

interface LyricsFocus extends LyricsFocusTarget {
  token: number;
}

interface PlayerState {
  initialized: boolean;
  tracks: Track[];
  currentTrack: Track | null;
  queueIndex: number;
  playbackQueue: Track[];
  radioSeed: Track | null;
  radioLoading: boolean;

  playTrackAndFillRadio: (
    track: Track,
    startMs?: number,
    queue?: Track[],
    options?: { forceStream?: boolean; queueIndex?: number; source?: "search" | "manual" },
  ) => Promise<void>;
  startTrackRadio: (track: Track) => Promise<void>;
  fillRadioQueue: (seed: Track, options?: { replace?: boolean; limit?: number }) => Promise<void>;
  maybeRefillRadio: () => Promise<void>;
  prefetchUpcomingStream: () => Promise<void>;

  view: AppView;
  librarySection: LibrarySection;
  selectedPlaylistId: string | null;
  selectedArtistName: string | null;
  selectedArtistSpotifyId: string | null;
  selectedAlbumId: string | null;
  selectedAlbumArtist: string | null;
  selectedAlbumTitle: string | null;
  selectedAlbumCoverUrl: string | null;
  selectedAlbumReleaseDate: string | null;
  selectedAlbumTotalTracks: number;
  /** Target row to reveal and highlight after navigation. */
  focusTrackId: string | null;
  focusTrackTitle: string | null;
  focusAlbumId: string | null;
  focusAlbumTitle: string | null;
  history: NavigationEntry[];
  currentIndex: number;
  lyricsMode: LyricsMode;
  lyricsModeLocked: boolean;
  focusMode: boolean;
  queueOpen: boolean;
  search: string;

  isPlaying: boolean;
  /** True while a virtual stream row is resolving its HTTPS media URL. */
  streamLoading: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  repeat: RepeatMode;
  shuffle: boolean;
  shuffleOrder: number[];

  lyrics: LyricLine[];
  lyricsRaw: string;
  lyricsSource: string | null;
  lyricsSynced: boolean;
  lyricsStatus: LyricsStatus;
  lyricsInstrumental: boolean;
  lyricsFocus: LyricsFocus | null;

  scanning: boolean;
  scanProgress: ScanProgress | null;

  init: () => Promise<void>;
  playTrack: (
    track: Track,
    startMs?: number,
    queue?: Track[],
    options?: { forceStream?: boolean; queueIndex?: number },
  ) => Promise<void>;
  togglePlay: () => Promise<void>;
  /** Pause main playback without toggling it back on. */
  pausePlayback: () => Promise<void>;
  next: (auto?: boolean) => Promise<void>;
  prev: () => Promise<void>;
  seek: (positionMs: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleRepeat: () => void;
  toggleShuffle: () => void;
  setShuffle: (shuffle: boolean) => void;
  addToQueue: (track: Track) => void;
  loadLyrics: (track: Track, force?: boolean) => Promise<void>;
  /** Ask the lyrics viewer to reveal a line after the track's lyrics load. */
  focusLyricsLine: (focus: LyricsFocusTarget) => void;
  clearLyricsFocus: () => void;

  setView: (view: AppView) => void;
  setLibrarySection: (section: LibrarySection) => void;
  openPlaylist: (playlistId: string) => void;
  openArtist: (
    artistName: string,
    spotifyArtistId?: string,
    focus?: { albumId?: string; albumTitle?: string },
  ) => void;
  openAlbum: (
    album: SpotifyAlbumSummary,
    focus?: { trackId?: string; trackTitle?: string },
  ) => void;
  navigate: (entry: NavigationEntry) => void;
  goBack: () => void;
  goForward: () => void;
  setLyricsMode: (mode: LyricsMode) => void;
  toggleFocus: () => void;
  toggleQueue: () => void;
  setSearch: (search: string) => void;

  scan: (paths: string[]) => Promise<void>;
  addMusicFolder: () => Promise<MusicFolderAddResult | null>;
  removeMusicFolder: (
    folderPath: string,
  ) => Promise<MusicFolderRemoveResult | null>;
  rescanMusicFolders: () => Promise<MusicFolderRescanResult | null>;
  clearTrackIndex: () => Promise<TrackIndexClearResult | null>;
  refreshLibrary: () => Promise<void>;
  handlePosition: (snapshot: PlaybackSnapshot) => void;
  handleScanProgress: (progress: ScanProgress) => void;
  handleEnded: () => void;
  /** Replace queued stream rows with the freshly scanned local file. */
  adoptDownloadedStream: (task: DownloadTask) => void;
}

function normalizeNavigationEntry(entry: NavigationEntry): NavigationEntry {
  if (entry.type === "library") {
    return {
      type: "library",
      section: entry.section ?? "tracks",
      ...(entry.query ? { query: entry.query } : {}),
    };
  }
  if (entry.type === "search") {
    return {
      type: "search",
      ...(entry.query ? { query: entry.query } : {}),
    };
  }
  if (entry.type === "artist-detail") {
    return {
      type: "artist-detail",
      artistId: entry.artistId,
      ...(entry.spotifyArtistId
        ? { spotifyArtistId: entry.spotifyArtistId }
        : {}),
      ...(entry.focusAlbumId ? { focusAlbumId: entry.focusAlbumId } : {}),
      ...(entry.focusAlbumTitle
        ? { focusAlbumTitle: entry.focusAlbumTitle }
        : {}),
    };
  }
  if (entry.type === "album-detail") {
    return {
      type: "album-detail",
      albumId: entry.albumId,
      ...(entry.artistName ? { artistName: entry.artistName } : {}),
      ...(entry.albumTitle ? { albumTitle: entry.albumTitle } : {}),
      ...(entry.coverUrl ? { coverUrl: entry.coverUrl } : {}),
      ...(entry.releaseDate ? { releaseDate: entry.releaseDate } : {}),
      ...(entry.totalTracks ? { totalTracks: entry.totalTracks } : {}),
      ...(entry.focusTrackId ? { focusTrackId: entry.focusTrackId } : {}),
      ...(entry.focusTrackTitle
        ? { focusTrackTitle: entry.focusTrackTitle }
        : {}),
    };
  }
  return entry;
}

function sameNavigationEntry(a: NavigationEntry, b: NavigationEntry): boolean {
  return (
    JSON.stringify(normalizeNavigationEntry(a)) ===
    JSON.stringify(normalizeNavigationEntry(b))
  );
}

function navigationState(entry: NavigationEntry): Partial<PlayerState> {
  const reset = {
    focusMode: false,
    selectedPlaylistId: null,
    selectedArtistName: null,
    selectedArtistSpotifyId: null,
    selectedAlbumId: null,
    selectedAlbumArtist: null,
    selectedAlbumTitle: null,
    selectedAlbumCoverUrl: null,
    selectedAlbumReleaseDate: null,
    selectedAlbumTotalTracks: 0,
    focusTrackId: null,
    focusTrackTitle: null,
    focusAlbumId: null,
    focusAlbumTitle: null,
    search: "",
  };

  switch (entry.type) {
    case "library":
      return {
        ...reset,
        view: "library",
        librarySection: entry.section ?? "tracks",
        search: entry.query ?? "",
      };
    case "artists":
      return {
        ...reset,
        view: "library",
        librarySection: "artists",
      };
    case "artist-detail":
      return {
        ...reset,
        view: "artist",
        librarySection: "artists",
        selectedArtistName: entry.artistId,
        selectedArtistSpotifyId: entry.spotifyArtistId ?? null,
        focusAlbumId: entry.focusAlbumId ?? null,
        focusAlbumTitle: entry.focusAlbumTitle ?? null,
      };
    case "album-detail":
      return {
        ...reset,
        view: "album-detail",
        librarySection: "artists",
        selectedAlbumId: entry.albumId,
        selectedAlbumArtist: entry.artistName ?? null,
        selectedAlbumTitle: entry.albumTitle ?? null,
        selectedAlbumCoverUrl: entry.coverUrl ?? null,
        selectedAlbumReleaseDate: entry.releaseDate ?? null,
        selectedAlbumTotalTracks: entry.totalTracks ?? 0,
        focusTrackId: entry.focusTrackId ?? null,
        focusTrackTitle: entry.focusTrackTitle ?? null,
      };
    case "playlist":
      return {
        ...reset,
        view: "playlist",
        selectedPlaylistId: entry.playlistId,
      };
    case "now-playing":
      return {
        ...reset,
        view: "player",
      };
    case "karaoke":
      return {
        ...reset,
        view: "karaoke",
      };
    case "stats":
      return {
        ...reset,
        view: "stats",
      };
    case "releases":
      return {
        ...reset,
        view: "releases",
      };
    case "discover":
      return {
        ...reset,
        view: "discover",
      };
    case "search":
      return {
        ...reset,
        view: "search",
        librarySection: "tracks",
        search: entry.query ?? "",
      };
  }
}

/** Karaoke can be opened before a track was ever selected. */
function ensurePlayableTrack(
  getState: () => PlayerState,
  setState: (partial: Partial<PlayerState>) => void,
): void {
  const { currentTrack, tracks, loadLyrics } = getState();
  const first = currentTrack ?? tracks[0];
  if (!first) return;
  if (!currentTrack) {
    setState({ currentTrack: first, durationMs: first.durationMs });
    void loadLyrics(first);
  }
}

// Queue slots, not track IDs, identify repeated entries. Keep the backing
// queue in its original order so disabling shuffle restores it immediately.
function shuffleSlots(length: number, current: number): number[] {
  const slots = Array.from({ length }, (_, index) => index);
  if (length < 2) return slots;
  [slots[0], slots[current]] = [slots[current], slots[0]];
  for (let i = length - 1; i > 1; i--) {
    const j = 1 + Math.floor(Math.random() * i);
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return slots;
}

function queueSlot(queue: Track[], track: Track, preferred?: number): number {
  if (preferred !== undefined && queue[preferred]?.id === track.id) return preferred;
  return Math.max(0, queue.findIndex((item) => item.id === track.id));
}

function refreshedQueue(state: PlayerState, tracks: Track[]) {
  const wasLibrary = state.playbackQueue.length === state.tracks.length &&
    state.playbackQueue.every((track, index) => track.id === state.tracks[index].id);
  const playbackQueue = wasLibrary ? tracks : state.playbackQueue;
  const queueIndex = state.currentTrack
    ? queueSlot(playbackQueue, state.currentTrack, state.queueIndex)
    : 0;
  const changed = state.shuffleOrder.length !== playbackQueue.length || queueIndex !== state.queueIndex;
  const shuffleOrder = state.shuffle && changed
    ? shuffleSlots(playbackQueue.length, queueIndex)
    : state.shuffleOrder;
  return { playbackQueue, queueIndex, shuffleOrder };
}

const RECENT_RADIO_SEED_WINDOW = 3;
const RADIO_REFILL_TRIGGER_LEFT = 5;
const RADIO_REFILL_EMPTY_COOLDOWN_MS = 30_000;
const RADIO_REFILL_ERROR_COOLDOWN_MS = 10_000;

let radioRequestToken = 0;
let lastRadioFillKey = "";
let lastPrefetchKey = "";
let radioRefillPromise: Promise<void> | null = null;
let radioRefillCooldownUntil = 0;
const radioExhaustedSeedKeys = new Set<string>();
let recentPlayedTracks: Track[] = [];

function trackRadioKey(track: Track): string {
  return trackIdentityKey(
    track.streamSpotifyId?.trim() || track.spotifyTrackId?.trim(),
    track.title,
    track.artist,
  );
}

function rememberPlayedTrack(track: Track): void {
  const key = trackRadioKey(track);
  recentPlayedTracks = [
    track,
    ...recentPlayedTracks.filter((item) => trackRadioKey(item) !== key),
  ].slice(0, RECENT_RADIO_SEED_WINDOW);
}

function resetRadioRefillState(): void {
  radioExhaustedSeedKeys.clear();
  radioRefillCooldownUntil = 0;
}

function normalizeLookup(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function queueTrackKey(track: Track): string {
  return trackRadioKey(track);
}

function toQueueTrackFromRadio(entry: TrackRadioResult["tracks"][number], localTracks: Track[]): Track {
  const local = entry.localPath
    ? localTracks.find((track) => track.path === entry.localPath)
    : undefined;
  const byId = !local && entry.spotifyId
    ? localTracks.find((track) => track.spotifyTrackId === entry.spotifyId)
    : undefined;
  const match = local ?? byId;
  if (match) {
    const spotifyId =
      match.spotifyTrackId?.trim() || entry.spotifyId?.trim() || null;
    return { ...match, spotifyTrackId: spotifyId, radioSource: true };
  }
  return {
    id: `radio:${entry.spotifyId || normalizeLookup(entry.title + "-" + entry.artist)}`,
    path: "",
    title: entry.title,
    artist: entry.artist,
    album: entry.album || "",
    albumArtist: entry.artist,
    spotifyTrackId: entry.spotifyId,
    genre: null,
    year: null,
    trackNo: null,
    durationMs: entry.durationMs || 0,
    format: "STREAM",
    bitrate: null,
    sampleRate: null,
    bitDepth: null,
    channels: null,
    fileSize: 0,
    fileName: "",
    modifiedAt: 0,
    coverPath: entry.coverUrl,
    coverFullPath: entry.coverUrl,
    coverPalettePath: entry.coverUrl,
    hasEmbeddedLyrics: false,
    addedAt: Date.now(),
    isStream: true,
    streamType: "full",
    streamSource: null,
    streamExpiresAt: null,
    streamLookup: {
      trackId: entry.spotifyId ?? undefined,
      title: entry.title,
      artist: entry.artist,
      artists: entry.artists,
      album: entry.album || undefined,
      durationMs: entry.durationMs || undefined,
      previewUrl: null,
    },
    streamReleaseId: entry.spotifyId ? `spotify-track-${entry.spotifyId}` : "spotify-radio",
    streamSpotifyId: entry.spotifyId ?? undefined,
    radioSource: true,
  };
}

function mergeRadioQueue(existing: Track[], incoming: Track[], seedKey: string): Track[] {
  const seen = new Set<string>([seedKey, ...existing.map(queueTrackKey)]);
  const next = [...existing];
  for (const track of incoming) {
    const key = queueTrackKey(track);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(track);
  }
  return next;
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  initialized: false,
  tracks: [],
  currentTrack: null,
  queueIndex: 0,
  playbackQueue: [],
  radioSeed: null,
  radioLoading: false,

  view: "library",
  librarySection: "tracks",
  selectedPlaylistId: null,
  selectedArtistName: null,
  selectedArtistSpotifyId: null,
  selectedAlbumId: null,
  selectedAlbumArtist: null,
  selectedAlbumTitle: null,
  selectedAlbumCoverUrl: null,
  selectedAlbumReleaseDate: null,
  selectedAlbumTotalTracks: 0,
  focusTrackId: null,
  focusTrackTitle: null,
  focusAlbumId: null,
  focusAlbumTitle: null,
  history: [{ type: "library", section: "tracks" }],
  currentIndex: 0,
  lyricsMode: "karaoke",
  lyricsModeLocked: false,
  focusMode: false,
  queueOpen: false,
  search: "",

  isPlaying: false,
  streamLoading: false,
  positionMs: 0,
  durationMs: 0,
  volume: 0.8,
  muted: false,
  repeat: "off",
  shuffle: false,
  shuffleOrder: [],

  lyrics: [],
  lyricsRaw: "",
  lyricsSource: null,
  lyricsSynced: false,
  lyricsStatus: "idle",
  lyricsInstrumental: false,
  lyricsFocus: null,

  scanning: false,
  scanProgress: null,

  init: async () => {
    if (initialized) return;
    initialized = true;
    set({ initialized: true });

    try {
      const [tracks, snapshot] = await Promise.all([
        backend.getTracks(),
        backend.getPlaybackState(),
      ]);
      const restored = snapshot.path
        ? tracks.find((track) => track.path === snapshot.path)
        : undefined;
      const current = restored ?? tracks[0] ?? null;
      const queueIndex = current
        ? Math.max(0, tracks.findIndex((track) => track.id === current.id))
        : 0;

      const storedVolume = Number.parseFloat(
        getPersistedSetting(PERSISTED_KEYS.playerVolume) ?? "",
      );
      const volume = Number.isFinite(storedVolume)
        ? Math.min(1, Math.max(0, storedVolume))
        : snapshot.volume / 100;

      set({
        tracks,
        playbackQueue: tracks,
        currentTrack: current,
        queueIndex,
        durationMs: current?.durationMs ?? snapshot.durationMs,
        positionMs: restored ? snapshot.positionMs : 0,
        isPlaying: Boolean(restored) && !snapshot.paused,
        volume,
      });

      if (volume !== snapshot.volume / 100) {
        void backend.setVolume(volume * 100);
      }
      if (current) {
        void get().loadLyrics(current);
      }
    } catch (error) {
      useToastStore.getState().push({
        kind: "error",
        title: "Could not load library",
        description: String(error),
      });
    }
  },

  playTrackAndFillRadio: async (track, startMs = 0, queue, options) => {
    await get().playTrack(track, startMs, queue, options);
    if (options?.source !== "search") return;
    if (!useSettingsStore.getState().autoplayRadio) return;
    void get().fillRadioQueue(track, { replace: false, limit: 25 });
  },

  fillRadioQueue: async (seed, options) => {
    const limit = options?.limit ?? 25;
    const token = ++radioRequestToken;
    resetRadioRefillState();
    const seedKey = trackRadioKey(seed);
    const fillKey = `${seedKey}:${options?.replace ? "replace" : "append"}`;
    if (!options?.replace && fillKey === lastRadioFillKey && get().radioLoading) return;
    lastRadioFillKey = fillKey;
    set({ radioLoading: true, radioSeed: seed });
    try {
      const state = get();
      const excludeKeys = Array.from(new Set([seedKey, ...state.playbackQueue.map(queueTrackKey)]));
      const result = await backend.getTrackRadio({
        spotifyId: seed.streamSpotifyId || seed.spotifyTrackId || undefined,
        title: seed.title,
        artist: seed.artist,
        duration: seed.durationMs || undefined,
        limit,
        excludeKeys,
      });
      if (token !== radioRequestToken) return;
      const mapped = result.tracks.map((entry) => toQueueTrackFromRadio(entry, get().tracks));
      const current = get();
      const baseQueue = options?.replace ? [current.currentTrack ?? seed] : (current.playbackQueue.length ? current.playbackQueue : [current.currentTrack ?? seed]);
      const nextQueue = mergeRadioQueue(baseQueue, mapped, seedKey);
      const active = current.currentTrack ?? seed;
      const queueIndex = queueSlot(nextQueue, active, current.queueIndex);
      const shuffleOrder = current.shuffle ? shuffleSlots(nextQueue.length, queueIndex) : [];
      set({ playbackQueue: nextQueue, queueIndex, shuffleOrder, radioLoading: false, radioSeed: seed });
    } catch (error) {
      if (token !== radioRequestToken) return;
      set({ radioLoading: false });
      console.warn("[radio] fill failed:", error);
    }
  },

  startTrackRadio: async (track) => {
    const token = ++radioRequestToken;
    resetRadioRefillState();
    set({ radioLoading: true, radioSeed: track });
    await get().playTrack(track, 0, [track], { queueIndex: 0 });
    try {
      const result = await backend.getTrackRadio({
        spotifyId: track.streamSpotifyId || track.spotifyTrackId || undefined,
        title: track.title,
        artist: track.artist,
        duration: track.durationMs || undefined,
        limit: 30,
        excludeKeys: [trackRadioKey(track)],
      });
      if (token !== radioRequestToken) return;
      const mapped = result.tracks.map((entry) => toQueueTrackFromRadio(entry, get().tracks));
      const current = get();
      const base = current.currentTrack ?? track;
      const queue = mergeRadioQueue([base], mapped, trackRadioKey(track));
      const queueIndex = queueSlot(queue, base, 0);
      set({
        playbackQueue: queue,
        queueIndex,
        shuffleOrder: current.shuffle ? shuffleSlots(queue.length, queueIndex) : [],
        radioLoading: false,
        radioSeed: track,
      });
    } catch (error) {
      if (token !== radioRequestToken) return;
      set({ radioLoading: false });
      useToastStore.getState().push({
        kind: "error",
        title: "Could not start track radio",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  },

  maybeRefillRadio: async () => {
    if (radioRefillPromise) return radioRefillPromise;
    const run = async (): Promise<void> => {
      const state = get();
      if (!useSettingsStore.getState().autoplayRadio || state.radioLoading) return;
      const queue = state.playbackQueue;
      if (queue.length === 0) return;
      const remaining = queue.length - (state.queueIndex + 1);
      if (remaining > RADIO_REFILL_TRIGGER_LEFT) return;
      if (Date.now() < radioRefillCooldownUntil) return;
      const initialSeed = state.radioSeed ?? state.currentTrack;
      if (!initialSeed) return;

      const token = radioRequestToken;
      const queueKeys = new Set(queue.map(queueTrackKey));
      const candidates: Track[] = [];
      const candidateKeys = new Set<string>();
      const addCandidate = (track: Track | null | undefined): void => {
        if (!track) return;
        const key = queueTrackKey(track);
        if (candidateKeys.has(key)) return;
        candidateKeys.add(key);
        candidates.push(track);
      };
      // Start with the current radio seed, then rotate through the last few
      // played tracks when its source pool is exhausted.
      addCandidate(initialSeed);
      for (const recent of recentPlayedTracks) addCandidate(recent);
      addCandidate(state.currentTrack);

      let failed = false;
      for (const seed of candidates) {
        const seedKey = queueTrackKey(seed);
        if (radioExhaustedSeedKeys.has(seedKey)) continue;
        try {
          const result = await backend.getTrackRadio({
            spotifyId: seed.streamSpotifyId || seed.spotifyTrackId || undefined,
            title: seed.title,
            artist: seed.artist,
            duration: seed.durationMs || undefined,
            limit: 20,
            excludeKeys: Array.from(new Set([...queueKeys, seedKey])),
          });
          if (token !== radioRequestToken) return;
          const mapped = result.tracks.map((entry) =>
            toQueueTrackFromRadio(entry, get().tracks),
          );
          const latest = get();
          const nextQueue = mergeRadioQueue(latest.playbackQueue, mapped, seedKey);
          if (nextQueue.length > latest.playbackQueue.length) {
            const queueIndex = queueSlot(
              nextQueue,
              latest.currentTrack ?? seed,
              latest.queueIndex,
            );
            set({
              playbackQueue: nextQueue,
              queueIndex,
              radioSeed: seed,
              shuffleOrder: latest.shuffle
                ? shuffleSlots(nextQueue.length, queueIndex)
                : latest.shuffleOrder,
            });
            radioRefillCooldownUntil = 0;
            return;
          }
          radioExhaustedSeedKeys.add(seedKey);
        } catch (error) {
          failed = true;
          console.warn("[radio] refill failed:", error);
        }
      }
      radioRefillCooldownUntil =
        Date.now() +
        (failed
          ? RADIO_REFILL_ERROR_COOLDOWN_MS
          : RADIO_REFILL_EMPTY_COOLDOWN_MS);
    };
    radioRefillPromise = run().finally(() => {
      radioRefillPromise = null;
    });
    return radioRefillPromise;
  },

  prefetchUpcomingStream: async () => {
    const state = get();
    const next = state.playbackQueue[state.queueIndex + 1];
    if (!next?.isStream || next.path) return;
    const key = `${queueTrackKey(next)}:${next.streamSpotifyId ?? ""}`;
    if (lastPrefetchKey === key) return;
    lastPrefetchKey = key;
    try {
      const resolved = await resolveStreamTrack(next, false);
      const latest = get();
      set({
        playbackQueue: latest.playbackQueue.map((item) =>
          queueTrackKey(item) === queueTrackKey(next) && item.isStream && !item.path
            ? {
                ...item,
                path: resolved.path,
                streamSource: resolved.streamSource,
                streamExpiresAt: resolved.streamExpiresAt,
                durationMs: resolved.durationMs || item.durationMs,
              }
            : item,
        ),
      });
    } catch {
      // best-effort prefetch
    }
  },

  playTrack: async (track, startMs = 0, queue, options) => {
    const request = ++playRequest;
    // A stream may take seconds to resolve before loadLyrics starts.
    ++lyricsRequest;
    cancelLyricsDebounce();
    const { tracks, view: currentView } = get();
    if (currentView !== "player" && currentView !== "karaoke") {
      get().navigate({ type: "karaoke" });
    }
    const playbackQueue = queue?.length ? queue : track.isStream || !tracks.length ? [track] : tracks;
    const queueIndex = queueSlot(playbackQueue, track, options?.queueIndex);
    const { shuffle, shuffleOrder } = get();
    let playable = track;
    const start = Math.max(0, Math.min(startMs, track.durationMs || startMs));

    // A stream row becomes current immediately so the player, cover and
    // lyrics react; resolving the media URL then fills the same queue slot.
    finalizeListeningSession(false);
    if (isTrackedListening(track)) beginListeningSession(track, start);
    rememberPlayedTrack(track);

    set({
      currentTrack: playable,
      playbackQueue,
      queueIndex,
      shuffleOrder: shuffle && (options?.queueIndex === undefined || shuffleOrder.length !== playbackQueue.length)
        ? shuffleSlots(playbackQueue.length, queueIndex)
        : shuffleOrder,
      view: currentView === "karaoke" ? "karaoke" : "player",
      durationMs: track.durationMs,
      positionMs: start,
      isPlaying: true,
      streamLoading: Boolean(track.isStream),
      lyrics: [],
      lyricsRaw: "",
      lyricsSource: null,
      lyricsSynced: false,
      lyricsStatus: "loading",
      lyricsInstrumental: false,
      lyricsFocus: null,
      // New track → re-run the automatic mode chain until the user locks one.
      lyricsModeLocked: false,
    });

    if (track.isStream) {
      // Resolving a stream URL can take seconds. Silence the previous track
      // now instead of leaving it audible under the loading row; if the lookup
      // fails the old track stays paused rather than sneaking back in.
      void backend.pause();
      try {
        playable = await resolveStreamTrack(track, options?.forceStream === true);
      } catch (error) {
        if (request !== playRequest) return;
        if (get().currentTrack?.id === track.id) {
          set({ isPlaying: false, streamLoading: false });
          useToastStore.getState().push({
            kind: "error",
            title: "Could not play stream",
            description:
              error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      // Another row may have won the race while yt-dlp was resolving; never
      // let the stale result hijack the newly selected track.
      if (request !== playRequest || get().currentTrack?.id !== playable.id) {
        return;
      }

      const latest = get();
      set({
        currentTrack: playable,
        playbackQueue: latest.playbackQueue.map((item) =>
          item.id === playable.id ? playable : item,
        ),
        streamLoading: false,
        durationMs: playable.durationMs,
      });
      // A pause/seek issued during resolution must not be undone by the late
      // stream URL. Resume starts the resolved row from the current position.
      if (!latest.isPlaying) {
        void get().loadLyrics(playable);
        return;
      }
    }

    if (!playable.isStream) void get().loadLyrics(playable);

    const startAt =
      get().currentTrack?.id === playable.id ? get().positionMs : start;

    try {
      const { crossfadeEnabled, crossfadeDuration } = useSettingsStore.getState();
      const crossfadeMs =
        crossfadeEnabled && !playable.isStream
          ? crossfadeDuration * 1000
          : 0;
      crossfadeArmedFor = playable.path;
      await backend.play(playable, playable.isStream ? startAt : start, crossfadeMs);
    } catch (error) {
      if (request !== playRequest) return;
      set({ isPlaying: false, streamLoading: false });
      useToastStore.getState().push({
        kind: "error",
        title: playable.isStream ? "Stream playback failed" : "Playback failed",
        description: playable.isStream
          ? "The media source did not play. Press play to fetch a fresh stream."
          : String(error),
      });
    }
    if (request === playRequest && playable.isStream) void get().loadLyrics(playable);
  },

  togglePlay: async () => {
    const { currentTrack, tracks, positionMs, durationMs, streamLoading } = get();
    if (!currentTrack) {
      const queue = get().playbackQueue;
      const first = queue[0] ?? tracks[0];
      if (first) await get().playTrack(first, 0, queue);
      return;
    }
    // A click during resolution only flips the intent. The resolver reads it
    // when it finishes, so pausing here never starts audio the user stopped.
    if (currentTrack.isStream && streamLoading) {
      set({ isPlaying: !get().isPlaying });
      return;
    }

    // A failed or nearly expired URL must be re-resolved, not resumed. Clear
    // the path so `resolveStreamTrack` performs a fresh yt-dlp lookup.
    const streamStale =
      currentTrack.isStream &&
      (backend.hasStreamError() ||
        Boolean(
          currentTrack.streamExpiresAt &&
            currentTrack.streamExpiresAt <= Date.now() + 5_000,
        ));
    if (streamStale) {
      const queue = get().playbackQueue;
      await get().playTrack(
        { ...currentTrack, path: "", streamExpiresAt: null },
        positionMs,
        queue.length > 0 ? queue : [currentTrack],
        { forceStream: true, queueIndex: get().queueIndex },
      );
      return;
    }

    if (durationMs > 0 && positionMs >= durationMs - 120) {
      get().seek(0);
    }

    try {
      // The selected track may not have been handed to the audio engine yet
      // (for example right after startup or a library scan).
      const snapshot = await backend.getPlaybackState();
      if (!snapshot.path || snapshot.path !== currentTrack.path) {
        const { playbackQueue, queueIndex } = get();
        await get().playTrack(currentTrack, positionMs, playbackQueue, { queueIndex });
        return;
      }

      if (currentTrack.isStream) {
        // Resume through the stream deck so a rejected play() reaches this
        // catch (and marks the URL stale) instead of being swallowed.
        if (snapshot.paused) {
          await backend.resume();
          set({ isPlaying: true });
        } else {
          await backend.pause();
          set({ isPlaying: false });
        }
        return;
      }

      const paused = await backend.togglePause();
      set({ isPlaying: !paused });
    } catch (error) {
      set({ isPlaying: false });
      useToastStore.getState().push({
        kind: "error",
        title: currentTrack.isStream ? "Stream playback failed" : "Playback failed",
        description: currentTrack.isStream
          ? "The media source did not play. Press play to fetch a fresh stream."
          : String(error),
      });
    }
  },

  pausePlayback: async () => {
    if (!get().isPlaying) return;
    try {
      await backend.pause();
      set({ isPlaying: false });
    } catch {
      // Preview playback must still start even if the main engine rejects.
      set({ isPlaying: false });
    }
  },

  next: async (auto = false) => {
    const { tracks, playbackQueue, queueIndex, repeat, shuffleOrder } = get();
    const queue = playbackQueue.length > 0 ? playbackQueue : tracks;
    if (queue.length === 0) return;

    if (auto && repeat === "one") {
      get().seek(0);
      try {
        await backend.resume();
        set({ isPlaying: true });
      } catch {
        set({ isPlaying: false });
      }
      return;
    }

    const position = shuffleOrder.length ? shuffleOrder.indexOf(queueIndex) : queueIndex;
    let index = position + 1;
    if (index >= queue.length) {
      if (repeat === "all" || !auto) {
        index = 0;
      } else {
        // Let an in-flight (or freshly triggered) radio refill finish before
        // declaring the queue over, otherwise a slow network response loses
        // the continuation race at the end of the last track.
        if (useSettingsStore.getState().autoplayRadio) {
          await (radioRefillPromise ?? get().maybeRefillRadio()).catch(
            () => undefined,
          );
          const latest = get();
          const latestQueue =
            latest.playbackQueue.length > 0 ? latest.playbackQueue : latest.tracks;
          const latestPos = latest.shuffleOrder.length
            ? latest.shuffleOrder.indexOf(latest.queueIndex)
            : latest.queueIndex;
          const nextPos = latestPos + 1;
          if (nextPos < latestQueue.length) {
            const nextSlot = latest.shuffleOrder.length
              ? latest.shuffleOrder[nextPos] ?? nextPos
              : nextPos;
            const nextTrack = latestQueue[nextSlot];
            if (nextTrack) {
              await get().playTrack(nextTrack, 0, latestQueue, {
                queueIndex: nextSlot,
              });
              return;
            }
          }
        }
        set({ isPlaying: false });
        await backend.pause();
        return;
      }
    }

    const slot = shuffleOrder[index] ?? index;
    const track = queue[slot];
    if (track) await get().playTrack(track, 0, queue, { queueIndex: slot });
  },

  prev: async () => {
    const { tracks, playbackQueue, queueIndex, repeat, shuffleOrder, positionMs } = get();
    const queue = playbackQueue.length > 0 ? playbackQueue : tracks;
    if (queue.length === 0) return;
    if (positionMs > 3_000) {
      get().seek(0);
      return;
    }
    let index = (shuffleOrder.length ? shuffleOrder.indexOf(queueIndex) : queueIndex) - 1;
    if (index < 0) index = repeat === "all" ? queue.length - 1 : 0;
    const slot = shuffleOrder[index] ?? index;
    const track = queue[slot];
    if (track) await get().playTrack(track, 0, queue, { queueIndex: slot });
  },

  seek: (positionMs) => {
    const duration = get().durationMs;
    const target = Math.max(
      0,
      Math.min(Math.round(positionMs), duration > 0 ? duration : Math.round(positionMs)),
    );
    set({ positionMs: target, isPlaying: get().isPlaying });
    void backend.seek(target).catch(() => undefined);
  },

  setVolume: (volume) => {
    const clamped = Math.min(1, Math.max(0, volume));
    set({ volume: clamped, muted: clamped === 0 ? get().muted : false });
    setPersistedSetting(PERSISTED_KEYS.playerVolume, String(clamped));
    void backend.setVolume(clamped * 100).catch(() => undefined);
  },

  toggleMute: () => {
    const { muted, volume } = get();
    if (muted) {
      set({ muted: false });
      void backend.setVolume(volume * 100).catch(() => undefined);
    } else {
      set({ muted: true });
      void backend.setVolume(0).catch(() => undefined);
    }
  },

  toggleRepeat: () => {
    const order: RepeatMode[] = ["off", "all", "one"];
    const next = order[(order.indexOf(get().repeat) + 1) % order.length];
    set({ repeat: next });
  },

  toggleShuffle: () => get().setShuffle(!get().shuffle),

  setShuffle: (shuffle) => {
    const { playbackQueue, queueIndex } = get();
    set({
      shuffle,
      shuffleOrder: shuffle ? shuffleSlots(playbackQueue.length, queueIndex) : [],
    });
  },

  addToQueue: (track) => {
    const { playbackQueue, queueIndex, currentTrack, tracks } = get();
    if (!currentTrack) {
      const next = [...playbackQueue, track];
      set({ playbackQueue: next, queueIndex: 0, shuffleOrder: get().shuffle ? shuffleSlots(next.length, 0) : [] });
      useToastStore.getState().push({
        kind: "success",
        title: "Added to queue",
        description: track.title,
      });
      return;
    }
    const queue = playbackQueue.length > 0 ? playbackQueue : tracks;
    const insertAt = Math.min(queue.length, queueIndex + 1);
    const next = [...queue];
    next.splice(insertAt, 0, track);
    const { shuffle, shuffleOrder } = get();
    const order = shuffleOrder.map((slot) => slot >= insertAt ? slot + 1 : slot);
    if (shuffle) order.splice(order.indexOf(queueIndex) + 1, 0, insertAt);
    set({ playbackQueue: next, shuffleOrder: order });
    useToastStore.getState().push({
      kind: "success",
      title: "Added to queue",
      description: track.title,
    });
  },

  loadLyrics: async (track, force = false) => {
    if (get().currentTrack?.id !== track.id) return;
    const request = ++lyricsRequest;
    const isCurrent = () =>
      request === lyricsRequest && get().currentTrack?.id === track.id;
    // Clear immediately: old karaoke must never survive a track switch.
    set({
      lyricsStatus: "loading",
      lyrics: [],
      lyricsRaw: "",
      lyricsSource: null,
      lyricsSynced: false,
      lyricsInstrumental: false,
    });

    // Start the provider deadline in parallel with the read-only cache probe.
    const deadline = waitForLyricsDebounce();
    try {
      const cached = !force && !track.isStream && typeof track.id === "number"
        ? await backend.cachedLyrics(track.id).catch(() => null)
        : null;
      if (!isCurrent()) return;
      if (cached) cancelLyricsDebounce();
      else await deadline;
      if (!isCurrent()) return;

      const payload = cached ?? (track.isStream
        ? await backend.getStreamLyrics({
            trackId: track.streamSpotifyId ?? track.spotifyTrackId ?? "",
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationMs: track.durationMs,
          })
        : await backend.getLyrics(
            typeof track.id === "number" ? track.id : 0,
            force,
          ));
      if (!isCurrent()) return;

      if (payload.instrumental) {
        set({
          lyricsStatus: "instrumental",
          lyricsSource: payload.source,
          lyricsSynced: false,
          lyricsInstrumental: true,
        });
        return;
      }

      if (payload.synced) {
        const lines = ensureWordTimings(parseLrc(payload.content));
        if (lines.length === 0) {
          set({ lyricsStatus: "empty", lyricsSource: payload.source });
          return;
        }
        // Priority is user configurable in Lyrics & Display → Sync mode priority.
        const autoMode: LyricsMode = pickAutoMode(lines);
        const { lyricsMode, lyricsModeLocked } = get();
        set({
          lyrics: lines,
          lyricsRaw: payload.content,
          lyricsSource: payload.source,
          lyricsSynced: true,
          lyricsStatus: "ready",
          lyricsInstrumental: false,
          lyricsMode: lyricsModeLocked ? lyricsMode : autoMode,
        });
        return;
      }

      const lines = parsePlainLyrics(payload.content);
      set({
        lyrics: lines,
        lyricsRaw: payload.content,
        lyricsSource: payload.source,
        lyricsSynced: false,
        lyricsStatus: lines.length > 0 ? "ready" : "empty",
        lyricsInstrumental: false,
        lyricsMode: "unsynced",
      });
    } catch (error) {
      if (!isCurrent()) return;
      set({
        lyricsStatus: "error",
        lyrics: [],
        lyricsRaw: "",
        lyricsSource: null,
        lyricsSynced: false,
      });
      if (force) {
        useToastStore.getState().push({
          kind: "error",
          title: "No lyrics found",
          description: String(error),
        });
      }
    }
  },

  setView: (view) => {
    const state = get();
    if (view === "player") {
      state.navigate({ type: "now-playing" });
      return;
    }
    if (view === "karaoke") {
      state.navigate({ type: "karaoke" });
      return;
    }
    if (view === "library") {
      state.navigate(
        state.librarySection === "artists"
          ? { type: "artists" }
          : {
              type: "library",
              section: state.librarySection,
              query: state.search || undefined,
            },
      );
      return;
    }
    if (view === "playlist") {
      if (state.selectedPlaylistId) {
        state.navigate({ type: "playlist", playlistId: state.selectedPlaylistId });
      } else {
        state.navigate({ type: "library", section: "playlists" });
      }
      return;
    }
    if (view === "artist") {
      if (state.selectedArtistName) {
        state.navigate({ type: "artist-detail", artistId: state.selectedArtistName });
      } else {
        state.navigate({ type: "artists" });
      }
      return;
    }
    if (view === "album-detail") {
      if (state.selectedAlbumId) {
        state.navigate({
          type: "album-detail",
          albumId: state.selectedAlbumId,
          artistName: state.selectedAlbumArtist ?? undefined,
          albumTitle: state.selectedAlbumTitle ?? undefined,
          coverUrl: state.selectedAlbumCoverUrl,
          releaseDate: state.selectedAlbumReleaseDate ?? undefined,
          totalTracks: state.selectedAlbumTotalTracks || undefined,
        });
      } else {
        state.navigate({ type: "search", query: "" });
      }
      return;
    }
    if (view === "stats") {
      state.navigate({ type: "stats" });
      return;
    }
    state.navigate({ type: "karaoke" });
  },

  setLibrarySection: (librarySection) => {
    if (librarySection === "artists") {
      get().navigate({ type: "artists" });
      return;
    }
    get().navigate({
      type: "library",
      section: librarySection,
      query: get().search || undefined,
    });
  },

  openPlaylist: (playlistId) =>
    get().navigate({ type: "playlist", playlistId }),

  openArtist: (artistId, spotifyArtistId, focus) =>
    get().navigate({
      type: "artist-detail",
      artistId,
      spotifyArtistId,
      ...(focus?.albumId ? { focusAlbumId: focus.albumId } : {}),
      ...(focus?.albumTitle ? { focusAlbumTitle: focus.albumTitle } : {}),
    }),

  openAlbum: (album, focus) =>
    get().navigate({
      type: "album-detail",
      albumId: album.id,
      artistName: album.artist || album.artists.join(", "),
      albumTitle: album.title,
      coverUrl: album.coverUrl,
      releaseDate: album.releaseDate,
      totalTracks: album.totalTracks,
      ...(focus?.trackId ? { focusTrackId: focus.trackId } : {}),
      ...(focus?.trackTitle ? { focusTrackTitle: focus.trackTitle } : {}),
    }),

  navigate: (entry) => {
    const nextEntry = normalizeNavigationEntry(entry);
    const { history, currentIndex } = get();
    const current = history[currentIndex];

    if (current && sameNavigationEntry(current, nextEntry)) {
      set(navigationState(nextEntry));
      if (nextEntry.type === "karaoke") ensurePlayableTrack(get, set);
      return;
    }

    const nextHistory = [...history.slice(0, currentIndex + 1), nextEntry];
    set({
      history: nextHistory,
      currentIndex: nextHistory.length - 1,
      ...navigationState(nextEntry),
    });
    if (nextEntry.type === "karaoke") ensurePlayableTrack(get, set);
  },

  goBack: () => {
    const { history, currentIndex } = get();
    if (currentIndex <= 0) return;
    const nextIndex = currentIndex - 1;
    const entry = history[nextIndex];
    if (!entry) return;
    set({ currentIndex: nextIndex, ...navigationState(entry) });
    if (entry.type === "karaoke") ensurePlayableTrack(get, set);
  },

  goForward: () => {
    const { history, currentIndex } = get();
    if (currentIndex >= history.length - 1) return;
    const nextIndex = currentIndex + 1;
    const entry = history[nextIndex];
    if (!entry) return;
    set({ currentIndex: nextIndex, ...navigationState(entry) });
    if (entry.type === "karaoke") ensurePlayableTrack(get, set);
  },

  setLyricsMode: (lyricsMode) => set({ lyricsMode, lyricsModeLocked: true }),

  focusLyricsLine: (focus) =>
    set({ lyricsFocus: { ...focus, token: ++lyricsFocusToken } }),

  clearLyricsFocus: () => set({ lyricsFocus: null }),

  toggleFocus: () => {
    const { focusMode, view } = get();
    if (!focusMode && view !== "player" && view !== "karaoke") {
      get().navigate({ type: "karaoke" });
    }
    set({ focusMode: !focusMode });
  },

  toggleQueue: () => set({ queueOpen: !get().queueOpen }),

  setSearch: (search) => {
    set((state) => {
      const current = state.history[state.currentIndex];
      if (current?.type !== "library" && current?.type !== "search") {
        return { search };
      }
      const history = [...state.history];
      history[state.currentIndex] = normalizeNavigationEntry({
        ...current,
        query: search,
      });
      return { search, history };
    });
  },

  addMusicFolder: async () => {
    set({
      scanning: true,
      scanProgress: { current: 0, total: 0, file: "Choose a music folder…" },
    });
    try {
      const result = await backend.addMusicFolder();
      if (result.cancelled) {
        set({ scanning: false, scanProgress: null });
        return result;
      }
      if (result.alreadyExists) {
        set({ scanning: false, scanProgress: null });
        useToastStore.getState().push({
          kind: "info",
          title: "Folder already in library",
          description: "This source is already being scanned.",
        });
        return result;
      }

      await get().refreshLibrary();
      set({ scanning: false, scanProgress: null });

      const summary = result.summary;
      useToastStore.getState().push({
        kind: "success",
        title: "Music folder added",
        description: summary
          ? `${summary.added} added · ${summary.updated} refreshed · ${summary.scanned.toLocaleString()} files`
          : "The source is ready.",
      });
      return result;
    } catch (error) {
      set({ scanning: false, scanProgress: null });
      useToastStore.getState().push({
        kind: "error",
        title: "Could not add music folder",
        description: String(error),
      });
      return null;
    }
  },

  removeMusicFolder: async (folderPath) => {
    try {
      const result = await backend.removeMusicFolder(folderPath);
      await get().refreshLibrary();
      useToastStore.getState().push({
        kind: "success",
        title: "✓ Folder removed and library updated",
        description: `${result.removedTracks.toLocaleString()} tracks removed · ${result.folders.length} ${result.folders.length === 1 ? "source" : "sources"} remaining`,
      });
      return result;
    } catch (error) {
      useToastStore.getState().push({
        kind: "error",
        title: "Could not remove folder",
        description: String(error),
      });
      return null;
    }
  },

  rescanMusicFolders: async () => {
    set({
      scanning: true,
      scanProgress: { current: 0, total: 0, file: "Preparing library…" },
    });
    try {
      const result = await backend.rescanMusicFolders();
      await get().refreshLibrary();
      set({ scanning: false, scanProgress: null });

      if (!result.summary) {
        useToastStore.getState().push({
          kind: "info",
          title: "No music folders",
          description: "Add a source folder before rescanning.",
        });
        return result;
      }

      const summary = result.summary;
      useToastStore.getState().push({
        kind: "success",
        title: "Library rescanned",
        description: `${summary.scanned.toLocaleString()} scanned · ${summary.added} added · ${(summary.durationMs / 1000).toFixed(1)}s${summary.errors.length > 0 ? ` · ${summary.errors.length} errors` : ""}`,
      });
      return result;
    } catch (error) {
      set({ scanning: false, scanProgress: null });
      useToastStore.getState().push({
        kind: "error",
        title: "Rescan failed",
        description: String(error),
      });
      return null;
    }
  },

  clearTrackIndex: async () => {
    try {
      const result = await backend.clearTrackIndex();
      await get().refreshLibrary();
      useToastStore.getState().push({
        kind: result.removedTracks > 0 ? "success" : "info",
        title:
          result.removedTracks > 0
            ? "Track index cleared"
            : "Track index already empty",
        description:
          result.removedTracks > 0
            ? `${result.removedTracks.toLocaleString()} ${result.removedTracks === 1 ? "track" : "tracks"} removed from the library index. Audio files, playlists, lyrics and settings stay untouched.`
            : "There are no indexed tracks to remove.",
      });
      return result;
    } catch (error) {
      useToastStore.getState().push({
        kind: "error",
        title: "Could not clear track index",
        description: String(error),
      });
      return null;
    }
  },

  scan: async (paths) => {
    set({
      scanning: true,
      scanProgress: { current: 0, total: 0, file: "Preparing library…" },
    });
    try {
      const summary = await backend.scanLibrary(paths, (progress) =>
        set({ scanProgress: progress }),
      );
      const tracks = await backend.getTracks();
      const previous = get();
      const current = previous.currentTrack;
      set({
        tracks,
        ...refreshedQueue(previous, tracks),
        scanning: false,
        scanProgress: null,
      });

      if (!current && tracks[0]) {
        set({ currentTrack: tracks[0], durationMs: tracks[0].durationMs });
        void get().loadLyrics(tracks[0]);
      }

      useToastStore.getState().push({
        kind: "success",
        title: summary.scanned > 0 ? "Library updated" : "Nothing new found",
        description:
          summary.scanned > 0
            ? `${summary.added} added · ${summary.updated} refreshed · ${(summary.durationMs / 1000).toFixed(1)}s`
            : "Pick another folder or check file permissions.",
      });
    } catch (error) {
      set({ scanning: false, scanProgress: null });
      useToastStore.getState().push({
        kind: "error",
        title: "Scan failed",
        description: String(error),
      });
    }
  },

  refreshLibrary: async () => {
    try {
      const tracks = await backend.getTracks();
      const previous = get();
      const current = previous.currentTrack
        ? tracks.find((track) => track.id === previous.currentTrack?.id) ??
          previous.currentTrack
        : null;
      set({ tracks, currentTrack: current, ...refreshedQueue(previous, tracks) });
      // Liked/Spotify rows resolve local availability from their own snapshot.
      // Re-running the match after any library change keeps statuses live
      // without a page reload.
      void useSpotifyLikedStore.getState().refresh();
    } catch (error) {
      console.error("[player] could not refresh library:", error);
    }
  },

  handlePosition: (snapshot) => {
    const current = get().currentTrack;
    if (!current) return;
    if (current.isStream) {
      // Ignore local-deck snapshots and stale URLs from a previous stream.
      // Stopping the local deck while yt-dlp resolves must not pause the row.
      if (!snapshot.path || snapshot.path !== current.path) return;
    } else if (snapshot.path && snapshot.path !== current.path) {
      return;
    }
    set({
      positionMs: snapshot.positionMs,
      durationMs: snapshot.durationMs || current.durationMs,
      isPlaying: !snapshot.paused && !snapshot.eof,
    });
    if (isTrackedListening(current)) noteListeningSnapshot(snapshot, current);

    // Autoplay/radio: pre-resolve next stream and refill queue near end.
    const duration = snapshot.durationMs || current.durationMs || 0;
    const remainingMs = duration - snapshot.positionMs;
    if (duration > 0 && !snapshot.paused && !snapshot.eof) {
      const nearEnd = remainingMs <= 20_000 || snapshot.positionMs / duration >= 0.75;
      if (nearEnd) {
        void get().prefetchUpcomingStream();
      }
      const queueState = get().playbackQueue;
      const left = queueState.length - (get().queueIndex + 1);
      if (left <= RADIO_REFILL_TRIGGER_LEFT) void get().maybeRefillRadio();
    }

    // Streams do not participate in the local crossfade pipeline; their next
    // track starts from the ended event instead.
    if (current.isStream) return;

    // Start the next track a little before the end so both decks can overlap.
    // The audio engine ignores `ended` from the outgoing deck once the new one
    // becomes active.
    const { crossfadeEnabled, crossfadeDuration } = useSettingsStore.getState();
    if (
      !crossfadeEnabled ||
      crossfadeDuration <= 0 ||
      crossfadeArmedFor !== current.path ||
      snapshot.paused ||
      snapshot.eof ||
      snapshot.positionMs <= 500 ||
      snapshot.durationMs <= 0
    ) {
      return;
    }
    const crossfadeRemaining = snapshot.durationMs - snapshot.positionMs;
    if (crossfadeRemaining <= 0 || crossfadeRemaining > crossfadeDuration * 1000) return;

    const { playbackQueue, queueIndex, repeat, shuffleOrder, tracks } = get();
    const queue = playbackQueue.length > 0 ? playbackQueue : tracks;
    if (queue.length < 2 || repeat === "one") return;
    const position = shuffleOrder.length ? shuffleOrder.indexOf(queueIndex) : queueIndex;
    const hasNext = position < queue.length - 1 || repeat === "all";
    if (!hasNext) return;

    crossfadeArmedFor = null;
    // The outgoing deck never fires `ended` after a crossfade, but the listener
    // effectively reached the end of the track and deserves the play credit.
    finalizeListeningSession(true);
    void get().next(true);
  },

  handleScanProgress: (scanProgress) => {
    if (get().scanning) set({ scanProgress });
  },

  handleEnded: () => {
    finalizeListeningSession(true);
    void get().next(true);
  },

  adoptDownloadedStream: (task) => {
    const state = get();
    const spotifyId = task.trackId?.trim();
    const local =
      state.tracks.find((track) => track.path === task.filePath) ??
      state.tracks.find(
        (track) =>
          Boolean(spotifyId) && track.spotifyTrackId === spotifyId,
      );
    if (!local) return;

    const queue = state.playbackQueue.map((item) =>
      item.isStream &&
      ((spotifyId && item.streamSpotifyId === spotifyId) ||
        (spotifyId && item.spotifyTrackId === spotifyId) ||
        item.id === `stream:${spotifyId}`)
        ? local
        : item,
    );

    // Never cut the currently audible stream. The local file takes over the
    // next time that queue slot starts; a paused row can swap immediately.
    if (
      state.currentTrack?.isStream &&
      spotifyId &&
      (state.currentTrack.streamSpotifyId === spotifyId ||
        state.currentTrack.spotifyTrackId === spotifyId)
    ) {
      if (!state.isPlaying) {
        const index = queueSlot(queue, local, state.queueIndex);
        set({
          currentTrack: local,
          playbackQueue: queue,
          queueIndex: index,
          durationMs: local.durationMs,
          streamLoading: false,
        });
        void get().loadLyrics(local);
        return;
      }
      set({ playbackQueue: queue });
      return;
    }

    set({ playbackQueue: queue });
  },
}));

// Apply the persisted volume before the first render so the player bar and the
// audio engine start at the stored level instead of the 0.8 default.
onPersistedSettingsLoaded((read) => {
  const raw = read(PERSISTED_KEYS.playerVolume);
  if (raw === null) return;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return;
  usePlayerStore.setState({ volume: Math.min(1, Math.max(0, parsed)) });
});
