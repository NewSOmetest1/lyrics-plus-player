import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { areArtistsMatching, artistPhoneticKey } from "../shared/translit";
import { isSpotifyTrackOnPC, spotifyKey } from "../shared/spotifyMatch";
import { trackIdentityKey } from "../shared/trackKey";
import type { PlaylistStore } from "./playlists";
import type { StatsStore } from "./stats";
import type {
  SpotifyCatalogService,
  SpotifyRadioMix,
  SpotifyRadioTrack,
} from "./spotify-catalog";
import type { LibraryStore } from "./store";
import type {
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
  SpotifyArtistSummary,
  SpotifyCatalogTrack,
  TrackRadioRequest,
  TrackRadioResult,
  TrackRadioTrack,
  TrackRecord,
} from "./types";

const CACHE_VERSION = 4;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SPOTIFY_GAP_MS = 380;
const MAX_ANCHOR_ARTISTS = 15;
const MAX_LIKED_ANCHORS = 40;
const MAX_RECENT_TRACKS = 10;
const MAX_RADIO_SEEDS = 7;
const MAX_RADIO_TRACKS_PER_MIX = 40;
const MAX_RADIO_CANDIDATES = 140;
const MAX_RADIO_METADATA = 64;
const RADIO_METADATA_CONCURRENCY = 8;
const MAX_PARTNER_ANCHORS = 6;
const MAX_RELATED_ARTISTS = 16;
const MAX_MIX_CANDIDATES = 180;
const MAX_DEEP_CUTS = 40;
const MAX_FEEDBACK_KEYS = 2000;
const RECENT_DAYS = 14;
const MIN_PLAYS = 2;
/** A related artist this many times more popular than its anchor is noise. */
const MAINSTREAM_RATIO = 8;

interface SpotifyLikedCacheItem {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  coverUrl?: string | null;
  addedAt?: number;
  localPath?: string | null;
}

interface SpotifyLikedCacheFile {
  items?: SpotifyLikedCacheItem[];
}

interface LikedItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl: string | null;
  addedAt: number;
  localPath: string | null;
}

interface RadioSeed {
  kind: "track" | "artist";
  id: string;
  name: string;
  /** Artist shown in the reason badge, e.g. "From LAZZY2WICE radio". */
  anchorArtist: string;
  weight: number;
}

interface AnchorTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  durationMs: number;
  source: "liked" | "recent";
  weight: number;
}

interface TasteProfile {
  anchors: DiscoverAnchor[];
  anchorTracks: AnchorTrack[];
  radioSeeds: RadioSeed[];
  localTracks: TrackRecord[];
  likedPaths: Set<string>;
  likedIds: Set<string>;
  collabGraph: Map<string, Map<string, number>>;
  topTracks: TrackRecord[];
}

interface ArtistSeed {
  key: string;
  id: string | null;
  name: string;
  imageUrl: string | null;
  sources: DiscoverSource[];
  seedArtists: string[];
  similarity: number;
  /** Top-track play count of the anchor that produced this seed. */
  topPlaycount?: number;
  /** Set when the artist is too mainstream for its anchor. */
  filtered?: boolean;
}

interface DiscoverCacheFile {
  version: 4;
  generatedAt: number;
  expiresAt: number;
  engines: string[];
  warnings: string[];
  anchors: DiscoverAnchor[];
  candidates: DiscoverTrack[];
  artists: DiscoverArtist[];
  deepCuts: DiscoverTrack[];
  mixes: DiscoverRadioMixSummary[];
  madeForYou: DiscoverRadioMixSummary[];
  stats: DiscoverPayload["stats"];
}

interface RadioEntry {
  id: string;
  count: number;
  seedArtists: Set<string>;
  position: number;
  fallback: SpotifyRadioTrack;
  coverUrl: string | null;
}

export interface RecommendationsDeps {
  store: LibraryStore;
  playlists: PlaylistStore;
  stats: StatsStore;
  spotify: SpotifyCatalogService;
  userDataDir: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function splitArtists(value: string): string[] {
  const normalized = value
    .replace(/\bw\/\s*/gi, " & ")
    .replace(/\s+\b(?:feat(?:uring)?|ft|vs)\.?\s+/gi, " & ")
    .replace(/\s*\/\s*/g, " & ")
    .replace(/\s+\bx\s+/gi, " & ")
    .trim();
  if (!normalized) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of normalized.split(/\s*[,;&]\s*/)) {
    const name = part.replace(/\s+/g, " ").trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

function artistKey(name: string): string {
  return artistPhoneticKey(name) || name.normalize("NFKC").toLocaleLowerCase();
}

function trackKey(id: string, title: string, artist: string): string {
  return trackIdentityKey(id, title, artist);
}

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

function asStringArray(value: unknown, limit: number | null = MAX_FEEDBACK_KEYS): string[] {
  if (!Array.isArray(value)) return [];
  const items = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  // Radio `excludeKeys` grow with an endless queue, so they pass limit = null.
  return limit === null ? items : items.slice(0, limit);
}

function emptyFeedback(): DiscoverFeedback {
  return {
    version: 1,
    dislikedTrackKeys: [],
    skippedTrackKeys: [],
    updatedAt: 0,
  };
}

function sourceList(values: Iterable<DiscoverSource>): DiscoverSource[] {
  return unique(values);
}

const PAREN_VERSION =
  /\s*[\[(](?:sped up|speed up|slowed(?:\s*\+?\s*reverb)?|reverb|remix|remaster(?:ed)?|piano|acoustic|instrumental|live|extended|radio edit|version|prod\.?\s+by[^)\]]*)[)\]]/gi;
const DASH_VERSION =
  /\s+-\s+(?:sped up|speed up|slowed(?:\s*\+?\s*reverb)?|reverb|remix|remaster(?:ed)?|piano|acoustic|instrumental|live|extended|radio edit|version).*$/i;
const PROD_SUFFIX = /\s+prod\.?\s+by\s+.*$/i;

/** Collapse "song", "song - slowed", "song (sped up)" into one family. */
function titleFamilyKey(title: string): string {
  const cleaned = title
    .replace(PAREN_VERSION, " ")
    .replace(DASH_VERSION, " ")
    .replace(PROD_SUFFIX, " ")
    .replace(/\s+/g, " ")
    .trim();
  return spotifyKey(cleaned) || spotifyKey(title);
}

function trackReason(track: DiscoverTrack): string {
  const anchors = track.seedArtists;
  const first = anchors[0] ?? "your top artists";
  const second = anchors[1];
  if (track.sources.includes("radio")) {
    const primary = track.artists[0] ?? track.artist;
    if (
      anchors.some((name) => areArtistsMatching(name, primary))
    ) {
      return `More from ${primary}`;
    }
    if ((track.overlapCount ?? 0) >= 2) {
      return `In ${track.overlapCount} radio mixes`;
    }
    return `From ${first} radio`;
  }
  if (track.sources.includes("collab")) return `Collab with ${first}`;
  if (track.sources.includes("artist-top")) return `More from ${first}`;
  if (track.sources.includes("deep-cut")) return `Deep cut from ${first}`;
  if (second) return `Similar to ${first} & ${second}`;
  return `Similar to ${first}`;
}

function artistReason(artist: DiscoverArtist): string {
  const first = artist.seedArtists[0] ?? "your top artists";
  const second = artist.seedArtists[1];
  if (artist.sources.includes("radio")) return `From ${first} radio`;
  if (artist.sources.includes("collab")) return `Collab with ${first}`;
  if (second) return `Similar to ${first} & ${second}`;
  return `Similar to ${first}`;
}

function freshnessScore(releaseDate: string | null): number {
  if (!releaseDate) return 0;
  const timestamp = Date.parse(
    releaseDate.length === 4 ? `${releaseDate}-01-01` : releaseDate,
  );
  if (!Number.isFinite(timestamp)) return 0;
  const days = (Date.now() - timestamp) / 86_400_000;
  if (days <= 90) return 1;
  if (days <= 365) return 0.45;
  return 0.1;
}

function obscurityScore(track: DiscoverTrack): number {
  const playcount = track.playcount ?? 0;
  const unknown = track.sources.includes("radio")
    ? 0.6
    : track.sources.includes("artist-top")
      ? 0.45
      : track.sources.includes("deep-cut")
        ? 0.65
        : 0.55;
  const playObscurity =
    playcount > 0 ? 1 - clamp(Math.log10(playcount) / 8, 0, 1) : unknown;
  const sourceObscurity = track.sources.includes("radio")
    ? 0.62
    : track.sources.includes("deep-cut")
      ? 0.75
      : track.sources.includes("collab")
        ? 0.55
        : 0.65;
  let value = playObscurity * 0.72 + sourceObscurity * 0.28;
  if (playcount >= 20_000_000) value *= 0.55;
  else if (playcount >= 10_000_000) value *= 0.75;
  return clamp(value, 0, 1);
}

function neutralScore(
  overlap: number,
  similarity: number,
  freshness: number,
  obscurity: number,
): number {
  return clamp(
    overlap * 0.45 +
      similarity * 0.25 +
      freshness * 0.1 +
      obscurity * 0.2,
    0,
    1,
  );
}

function sourcePenalty(track: DiscoverTrack): number {
  if (track.sources.includes("artist-top")) return 0.8;
  if (track.sources.includes("collab")) return 1.04;
  return 1;
}

function toTrackCandidate(
  track: SpotifyCatalogTrack,
  options: {
    sources: DiscoverSource[];
    anchors: string[];
    similarity: number;
    overlapCount?: number;
  },
): DiscoverTrack {
  const artists =
    track.artists.length > 0 ? track.artists : splitArtists(track.artist);
  const artist = track.artist || artists.join(", ");
  return {
    key: trackKey(track.id, track.title, artist),
    id: track.id,
    title: track.title,
    artist,
    artists,
    album: track.album,
    albumId: track.albumId,
    coverUrl: track.coverUrl,
    durationMs: track.durationMs,
    spotifyUrl: track.spotifyUrl,
    playcount: track.playcount ?? null,
    releaseDate: track.releaseDate ?? null,
    reason: "",
    sources: sourceList(options.sources),
    seedArtists: unique(options.anchors),
    overlapCount: options.overlapCount,
    overlapScore: 0,
    similarityScore: options.similarity,
    freshnessScore: 0,
    obscurityScore: 0,
    score: 0,
    downloadable: Boolean(track.id && track.spotifyUrl),
    streamable: true,
  };
}

function mergeCandidate(
  map: Map<string, DiscoverTrack>,
  candidate: DiscoverTrack,
): void {
  const existing = map.get(candidate.key);
  if (!existing) {
    map.set(candidate.key, candidate);
    return;
  }
  existing.sources = sourceList([...existing.sources, ...candidate.sources]);
  existing.seedArtists = unique([
    ...existing.seedArtists,
    ...candidate.seedArtists,
  ]);
  existing.similarityScore = Math.max(
    existing.similarityScore,
    candidate.similarityScore,
  );
  existing.overlapCount = Math.max(
    existing.overlapCount ?? 0,
    candidate.overlapCount ?? 0,
  );
  existing.playcount = existing.playcount ?? candidate.playcount;
  existing.releaseDate = existing.releaseDate ?? candidate.releaseDate;
  existing.coverUrl = existing.coverUrl ?? candidate.coverUrl;
  existing.album = existing.album || candidate.album;
  existing.albumId = existing.albumId ?? candidate.albumId;
  existing.durationMs = existing.durationMs || candidate.durationMs;
  existing.downloadable = existing.downloadable || candidate.downloadable;
  existing.streamable = existing.streamable || candidate.streamable;
}

function mergeArtist(
  map: Map<string, ArtistSeed>,
  seed: ArtistSeed,
): void {
  const existing = map.get(seed.key);
  if (!existing) {
    map.set(seed.key, seed);
    return;
  }
  existing.id = existing.id ?? seed.id;
  existing.imageUrl = existing.imageUrl ?? seed.imageUrl;
  existing.sources = sourceList([...existing.sources, ...seed.sources]);
  existing.seedArtists = unique([...existing.seedArtists, ...seed.seedArtists]);
  existing.similarity = Math.max(existing.similarity, seed.similarity);
  existing.topPlaycount = Math.max(
    existing.topPlaycount ?? 0,
    seed.topPlaycount ?? 0,
  );
  existing.filtered = Boolean(existing.filtered || seed.filtered);
}

function anchorWeightMap(
  anchors: DiscoverAnchor[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const anchor of anchors) {
    const key = artistKey(anchor.name);
    map.set(key, Math.max(map.get(key) ?? 0, anchor.weight));
  }
  return map;
}

function isAnchorArtist(
  names: string[],
  weights: Map<string, number>,
): boolean {
  return names.some((name) => weights.has(artistKey(name)));
}

function anchorShare(
  seedArtists: string[],
  weights: Map<string, number>,
): number {
  const total = [...weights.values()].reduce((sum, value) => sum + value, 0);
  if (total <= 0) return 0;
  const own = unique(seedArtists).reduce(
    (sum, name) => sum + (weights.get(artistKey(name)) ?? 0),
    0,
  );
  return clamp(own / total, 0, 1);
}

function candidateOverlap(
  track: DiscoverTrack,
  weights: Map<string, number>,
): number {
  const share = anchorShare(track.seedArtists, weights);
  const consensus = clamp((track.overlapCount ?? 0) / 3, 0, 1);
  return clamp(
    0.55 * Math.min(1, share * 2.5) + 0.45 * consensus,
    0,
    1,
  );
}

function artistScore(
  artist: DiscoverArtist,
  weights: Map<string, number>,
): number {
  const share = anchorShare(artist.seedArtists, weights);
  return clamp(
    artist.similarityScore * 0.62 + Math.min(1, share * 2.5) * 0.38,
    0,
    1,
  );
}

function toRadioCandidate(
  entry: RadioEntry,
  meta: SpotifyCatalogTrack | null,
  weights: Map<string, number>,
): DiscoverTrack | null {
  const title = meta?.title.trim() || entry.fallback.title.trim();
  const artist = meta?.artist.trim() || entry.fallback.artist.trim();
  if (!title || !artist) return null;
  const artists =
    meta?.artists && meta.artists.length > 0
      ? meta.artists
      : splitArtists(artist);
  const seedArtists = [...entry.seedArtists];
  const share = anchorShare(seedArtists, weights);
  const similarity = clamp(
    0.5 + entry.count * 0.08 + Math.min(1, share * 2.5) * 0.3,
    0,
    1,
  );
  return {
    key: trackKey(entry.id, title, artist),
    id: entry.id,
    title,
    artist,
    artists,
    album: meta?.album ?? "",
    albumId: meta?.albumId ?? null,
    coverUrl: meta?.coverUrl ?? entry.coverUrl,
    durationMs: meta?.durationMs || entry.fallback.durationMs,
    spotifyUrl: `https://open.spotify.com/track/${entry.id}`,
    playcount: meta?.playcount ?? null,
    releaseDate: meta?.releaseDate ?? entry.fallback.releaseDate,
    reason: "",
    sources: ["radio"],
    seedArtists,
    overlapCount: entry.count,
    overlapScore: 0,
    similarityScore: similarity,
    freshnessScore: 0,
    obscurityScore: 0,
    score: 0,
    downloadable: true,
    streamable: true,
  };
}

export class RecommendationsService {
  private readonly cacheFile: string;
  private readonly feedbackFile: string;
  private readonly spotifyLikedFile: string;
  private cache: DiscoverCacheFile | null = null;
  private cacheLoaded = false;
  private feedback: DiscoverFeedback | null = null;
  private generating: Promise<DiscoverPayload> | null = null;
  private readonly artistSearchCache = new Map<
    string,
    SpotifyArtistSummary | null
  >();
  private readonly overviewCache = new Map<
    string,
    Awaited<ReturnType<SpotifyCatalogService["discoverArtist"]>> | null
  >();
  private readonly trackSearchCache = new Map<
    string,
    SpotifyCatalogTrack | null
  >();

  constructor(private readonly deps: RecommendationsDeps) {
    this.cacheFile = path.join(deps.userDataDir, "discover-cache.json");
    this.feedbackFile = path.join(deps.userDataDir, "discover-feedback.json");
    this.spotifyLikedFile = path.join(deps.userDataDir, "spotify-liked.json");
  }

  async get(force = false): Promise<DiscoverPayload> {
    if (force) return this.generateAndStore();
    const cache = this.loadCache();
    if (cache && cache.expiresAt > Date.now()) return this.finalize(cache);
    try {
      return await this.generateAndStore();
    } catch (error) {
      // A failed rebuild must not blank the view: stale rows still beat none.
      if (cache) return this.finalize(cache);
      throw error;
    }
  }

  async refresh(): Promise<DiscoverPayload> {
    return this.generateAndStore();
  }

  /**
   * Resolve a Spotify mix card into a playable queue. Works for both the
   * generated radio cards and the account's Made For You shelf. The cache
   * only stores the playlist summary; track metadata is fetched on first
   * play and then cached by the Spotify catalog service.
   */
  async getRadioMix(rawPlaylistId: string): Promise<DiscoverRadioMix | null> {
    const playlistId = rawPlaylistId.trim();
    if (!playlistId) return null;
    const cache = this.loadCache();
    const summary =
      [...(cache?.mixes ?? []), ...(cache?.madeForYou ?? [])].find(
        (mix) => mix.id === playlistId,
      ) ?? null;
    const mix = await this.deps.spotify.radioPlaylist(playlistId);
    if (!mix) return null;

    const tracks: DiscoverRadioTrack[] = mix.tracks
      .map((track) => ({
        id: track.id,
        title: track.title.trim(),
        artist: track.artist.trim(),
        artists:
          track.artists.length > 0
            ? track.artists
            : splitArtists(track.artist),
        album: track.album ?? "",
        albumId: track.albumId ?? null,
        coverUrl: track.coverUrl ?? mix.coverUrl,
        durationMs: track.durationMs,
        spotifyUrl: `https://open.spotify.com/track/${track.id}`,
        releaseDate: track.releaseDate,
      }))
      .filter((track) => track.id && track.title && track.artist);
    if (tracks.length === 0) return null;

    return {
      id: playlistId,
      name: summary?.name || mix.name || "Spotify Radio",
      description: summary?.description || mix.description,
      coverUrl: summary?.coverUrl ?? mix.coverUrl,
      seedArtist: summary?.seedArtist ?? "",
      trackCount: mix.tracks.length,
      kind: summary?.kind ?? "radio",
      format: summary?.format,
      tracks,
    };
  }

  async getTrackRadio(raw: unknown): Promise<TrackRadioResult> {
    const request = this.normalizeTrackRadioRequest(raw);
    const limit = request.limit ?? 25;
    const exclude = new Set(request.excludeKeys ?? []);
    const localTracks = this.deps.store.getTracks();
    const liked = this.loadSpotifyLiked();
    const localByPath = new Map(
      localTracks.map((track) => [path.resolve(track.path), track]),
    );
    const localBySpotifyId = new Map<string, TrackRecord>();
    for (const track of localTracks) {
      const id = track.spotifyTrackId?.trim();
      if (id && !localBySpotifyId.has(id)) localBySpotifyId.set(id, track);
    }
    for (const item of liked.items) {
      if (!item.localPath || !item.id) continue;
      const local = localByPath.get(path.resolve(item.localPath));
      if (local && !localBySpotifyId.has(item.id)) localBySpotifyId.set(item.id, local);
    }

    const seedSpotifyId = await this.resolveSeedSpotifyId(request, localTracks);
    const seedKey = seedSpotifyId
      ? `spotify:${seedSpotifyId}`
      : trackKey("", request.title, request.artist);
    exclude.add(seedKey);

    // No result cache here: every request filters the current pool by the
    // renderer's growing excludeKeys, so an exhausted seed yields an empty
    // page instead of replaying one truncated batch forever. The underlying
    // Spotify mix itself is cached by SpotifyCatalogService.radioForSeed.
    const feedback = this.loadFeedback();
    const disliked = new Set(feedback.dislikedTrackKeys);
    const out: TrackRadioTrack[] = [];
    const seen = new Set<string>([seedKey, ...exclude]);

    const push = (track: TrackRadioTrack | null): void => {
      if (!track) return;
      if (seen.has(track.key) || disliked.has(track.key)) return;
      seen.add(track.key);
      out.push(track);
    };

    let source: TrackRadioResult["source"] = "fallback";

    if (seedSpotifyId) {
      try {
        const mix = await this.deps.spotify.radioForSeed(`spotify:track:${seedSpotifyId}`);
        if (mix?.tracks?.length) {
          source = "spotify-radio";
          for (const entry of mix.tracks) {
            push(
              this.toRadioTrack(
                {
                  id: entry.id,
                  title: entry.title,
                  artist: entry.artist,
                  artists: entry.artists,
                  album: entry.album ?? "",
                  albumId: entry.albumId ?? null,
                  coverUrl: entry.coverUrl ?? mix.coverUrl,
                  durationMs: entry.durationMs,
                },
                localBySpotifyId,
                localTracks,
              ),
            );
            if (out.length >= limit) break;
          }
        }
      } catch {
        // fallback below
      }
    }

    if (out.length < limit) {
      await this.fillTrackRadioFallback({
        request,
        seedSpotifyId,
        localTracks,
        localBySpotifyId,
        liked,
        limit,
        push,
        hasEnough: () => out.length >= limit,
      });
    }

    return {
      seedSpotifyId,
      tracks: out.slice(0, limit),
      source,
    };
  }

  private normalizeTrackRadioRequest(raw: unknown): TrackRadioRequest & { limit: number } {
    const record = (raw ?? {}) as Record<string, unknown>;
    const title = typeof record.title === "string" ? record.title.trim() : "";
    const artist = typeof record.artist === "string" ? record.artist.trim() : "";
    const spotifyId =
      typeof record.spotifyId === "string" && record.spotifyId.trim()
        ? record.spotifyId.trim()
        : undefined;
    const duration =
      typeof record.duration === "number" && Number.isFinite(record.duration)
        ? Math.max(0, Math.round(record.duration))
        : undefined;
    const limitRaw =
      typeof record.limit === "number" && Number.isFinite(record.limit)
        ? Math.round(record.limit)
        : 25;
    return {
      spotifyId,
      title,
      artist,
      duration,
      limit: Math.min(50, Math.max(5, limitRaw)),
      excludeKeys: asStringArray(record.excludeKeys, null),
    };
  }

  private async resolveSeedSpotifyId(
    request: TrackRadioRequest,
    localTracks: TrackRecord[],
  ): Promise<string | null> {
    if (request.spotifyId?.trim()) return request.spotifyId.trim();
    const local = localTracks.find((track) => {
      if (!track.spotifyTrackId) return false;
      return (
        spotifyKey(track.title) === spotifyKey(request.title) &&
        areArtistsMatching(track.artist, request.artist)
      );
    });
    if (local?.spotifyTrackId) return local.spotifyTrackId;

    try {
      const search = await this.deps.spotify.search(`${request.artist} ${request.title}`.trim());
      const match = search.tracks.find((track) => {
        const titleOk =
          spotifyKey(track.title) === spotifyKey(request.title) ||
          spotifyKey(track.title).includes(spotifyKey(request.title)) ||
          spotifyKey(request.title).includes(spotifyKey(track.title));
        const artistOk = splitArtists(request.artist).some((name) =>
          areArtistsMatching(name, track.artist),
        );
        return titleOk && artistOk;
      });
      return match?.id ?? search.tracks[0]?.id ?? null;
    } catch {
      return null;
    }
  }

  private toRadioTrack(
    track: {
      id?: string | null;
      title: string;
      artist: string;
      artists?: string[];
      album?: string;
      albumId?: string | null;
      coverUrl?: string | null;
      durationMs?: number;
    },
    localBySpotifyId: Map<string, TrackRecord>,
    localTracks: TrackRecord[],
  ): TrackRadioTrack | null {
    const title = track.title.trim();
    const artist = track.artist.trim();
    if (!title || !artist) return null;
    const spotifyId = track.id?.trim() || null;
    const local =
      (spotifyId ? localBySpotifyId.get(spotifyId) : undefined) ??
      localTracks.find(
        (item) =>
          spotifyKey(item.title) === spotifyKey(title) &&
          areArtistsMatching(item.artist, artist),
      ) ??
      null;
    // Prefer the local track's linked id so renderer-side queue keys, which
    // derive from the local record, stay identical to the server's keys.
    const identityId = local?.spotifyTrackId?.trim() || spotifyId || null;
    return {
      key: trackKey(identityId ?? "", title, artist),
      spotifyId,
      title,
      artist,
      artists:
        track.artists && track.artists.length > 0
          ? track.artists
          : splitArtists(artist),
      album: track.album?.trim() ?? local?.album ?? "",
      albumId: track.albumId ?? null,
      coverUrl: track.coverUrl ?? (local ? this.localCoverUrl(local) : null),
      durationMs: track.durationMs ?? local?.durationMs ?? 0,
      localPath: local?.path ?? null,
    };
  }

  private localCoverUrl(track: TrackRecord): string | null {
    const cover = track.coverPath?.trim() || track.coverFullPath?.trim() || null;
    return cover;
  }

  private async fillTrackRadioFallback(args: {
    request: TrackRadioRequest;
    seedSpotifyId: string | null;
    localTracks: TrackRecord[];
    localBySpotifyId: Map<string, TrackRecord>;
    liked: { items: LikedItem[] };
    limit: number;
    push: (track: TrackRadioTrack | null) => void;
    hasEnough: () => boolean;
  }): Promise<void> {
    const {
      request,
      seedSpotifyId,
      localTracks,
      localBySpotifyId,
      liked,
      push,
      hasEnough,
    } = args;

    const primaryArtist = splitArtists(request.artist)[0] ?? request.artist;
    const localMatches = localTracks.filter((track) =>
      areArtistsMatching(track.artist, primaryArtist),
    );
    for (const track of localMatches) {
      push({
        key: trackKey(track.spotifyTrackId ?? "", track.title, track.artist),
        spotifyId: track.spotifyTrackId ?? null,
        title: track.title,
        artist: track.artist,
        artists: splitArtists(track.artist),
        album: track.album,
        albumId: null,
        coverUrl: this.localCoverUrl(track),
        durationMs: track.durationMs,
        localPath: track.path,
      });
      if (hasEnough()) return;
    }

    // Liked songs by same/related artists.
    for (const item of liked.items) {
      if (!areArtistsMatching(item.artist, primaryArtist)) continue;
      push(
        this.toRadioTrack(
          {
            id: item.id,
            title: item.title,
            artist: item.artist,
            artists: splitArtists(item.artist),
            album: item.album,
            coverUrl: item.coverUrl,
            durationMs: item.durationMs,
          },
          localBySpotifyId,
          localTracks,
        ),
      );
      if (hasEnough()) return;
    }

    // Related artists top tracks via existing discover graph.
    try {
      let artistId: string | null = null;
      if (seedSpotifyId) {
        const meta = await this.deps.spotify.trackMetadata(seedSpotifyId);
        // no direct artist id in trackMetadata; fallback to search artist below
        void meta;
      }
      const artistSearch = await this.deps.spotify.search(primaryArtist);
      artistId = artistSearch.artists[0]?.id ?? null;
      if (artistId) {
        const overview = await this.deps.spotify.discoverArtist(artistId);
        for (const related of (overview.related ?? []).slice(0, 6)) {
          const rel = await this.deps.spotify.discoverArtist(related.id);
          for (const top of (rel.topTracks ?? []).slice(0, 4)) {
            push(this.toRadioTrack(top, localBySpotifyId, localTracks));
            if (hasEnough()) return;
          }
        }
        for (const top of (overview.topTracks ?? []).slice(0, 10)) {
          push(this.toRadioTrack(top, localBySpotifyId, localTracks));
          if (hasEnough()) return;
        }
      }
    } catch {
      // no-op, best-effort fallback
    }

    // Last resort: local collabs / same-artist by string contains.
    for (const track of localTracks) {
      if (!track.artist.toLowerCase().includes(primaryArtist.toLowerCase())) continue;
      push(this.toRadioTrack({ ...track, id: track.spotifyTrackId ?? null, artists: splitArtists(track.artist), coverUrl: this.localCoverUrl(track) }, localBySpotifyId, localTracks));
      if (hasEnough()) return;
    }
  }

  async recordFeedback(raw: unknown): Promise<DiscoverPayload> {
    const request = this.normalizeFeedback(raw);
    if (!request) {
      const cache = this.loadCache();
      return cache ? this.finalize(cache) : this.get();
    }

    const feedback = this.loadFeedback();
    const key = request.trackKey;
    if (request.action === "dislike") {
      feedback.dislikedTrackKeys = unique([
        key,
        ...feedback.dislikedTrackKeys.filter((item) => item !== key),
      ]).slice(0, MAX_FEEDBACK_KEYS);
    } else {
      feedback.skippedTrackKeys = unique([
        key,
        ...feedback.skippedTrackKeys.filter((item) => item !== key),
      ]).slice(0, MAX_FEEDBACK_KEYS);
    }
    feedback.updatedAt = Date.now();
    this.feedback = feedback;
    writeJson(this.feedbackFile, feedback);

    const cache = this.loadCache();
    return cache ? this.finalize(cache) : this.get();
  }

  dispose(): void {
    this.cache = null;
    this.cacheLoaded = false;
  }

  private normalizeFeedback(raw: unknown): DiscoverFeedbackRequest | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const action =
      record.action === "dislike"
        ? "dislike"
        : record.action === "skip"
          ? "skip"
          : null;
    const trackKeyValue =
      typeof record.trackKey === "string" ? record.trackKey.trim() : "";
    if (!action || !trackKeyValue) return null;
    return {
      action,
      trackKey: trackKeyValue,
      trackId:
        typeof record.trackId === "string" ? record.trackId.trim() : undefined,
      title:
        typeof record.title === "string" ? record.title.trim() : undefined,
      artist:
        typeof record.artist === "string" ? record.artist.trim() : undefined,
    };
  }

  private loadFeedback(): DiscoverFeedback {
    if (this.feedback) return this.feedback;
    const parsed = readJson<Partial<DiscoverFeedback>>(this.feedbackFile);
    const feedback: DiscoverFeedback = {
      version: 1,
      dislikedTrackKeys: asStringArray(parsed?.dislikedTrackKeys),
      skippedTrackKeys: asStringArray(parsed?.skippedTrackKeys),
      updatedAt:
        typeof parsed?.updatedAt === "number" ? parsed.updatedAt : 0,
    };
    this.feedback = feedback;
    return feedback;
  }

  private loadCache(): DiscoverCacheFile | null {
    if (this.cacheLoaded) return this.cache;
    this.cacheLoaded = true;
    const parsed = readJson<Partial<DiscoverCacheFile>>(this.cacheFile);
    if (
      !parsed ||
      parsed.version !== CACHE_VERSION ||
      !Array.isArray(parsed.candidates) ||
      !Array.isArray(parsed.deepCuts) ||
      !Array.isArray(parsed.artists) ||
      !Array.isArray(parsed.anchors) ||
      !Array.isArray(parsed.mixes) ||
      !Array.isArray(parsed.madeForYou) ||
      typeof parsed.generatedAt !== "number" ||
      typeof parsed.expiresAt !== "number"
    ) {
      this.cache = null;
      return null;
    }
    this.cache = {
      version: CACHE_VERSION,
      generatedAt: parsed.generatedAt,
      expiresAt: parsed.expiresAt,
      engines: asStringArray(parsed.engines),
      warnings: asStringArray(parsed.warnings),
      anchors: parsed.anchors as DiscoverAnchor[],
      candidates: parsed.candidates as DiscoverTrack[],
      artists: parsed.artists as DiscoverArtist[],
      deepCuts: parsed.deepCuts as DiscoverTrack[],
      mixes: parsed.mixes as DiscoverRadioMixSummary[],
      madeForYou: parsed.madeForYou as DiscoverRadioMixSummary[],
      stats:
        parsed.stats && typeof parsed.stats === "object"
          ? {
              localTracks: Number(parsed.stats.localTracks) || 0,
              likedTracks: Number(parsed.stats.likedTracks) || 0,
              candidates: Number(parsed.stats.candidates) || 0,
            }
          : { localTracks: 0, likedTracks: 0, candidates: 0 },
    };
    return this.cache;
  }

  private generateAndStore(): Promise<DiscoverPayload> {
    if (this.generating) return this.generating;
    this.generating = this.generate()
      .then((cache) => {
        this.cache = cache;
        this.cacheLoaded = true;
        writeJson(this.cacheFile, cache);
        return this.finalize(cache);
      })
      .finally(() => {
        this.generating = null;
      });
    return this.generating;
  }

  private async generate(): Promise<DiscoverCacheFile> {
    const profile = this.buildTasteProfile();
    const warnings: string[] = [];
    const related = new Map<string, ArtistSeed>();
    const candidates = new Map<string, DiscoverTrack>();
    const deepCuts = new Map<string, DiscoverTrack>();
    const localArtistKeys = new Set(
      profile.localTracks.flatMap((track) =>
        splitArtists(track.artist).map(artistKey),
      ),
    );
    const anchorKeys = new Set(
      profile.anchors.map((anchor) => artistKey(anchor.name)),
    );
    const weights = anchorWeightMap(profile.anchors);

    const radio = await this.collectRadio(
      profile,
      weights,
      related,
      candidates,
      warnings,
    );
    const radioWorked = radio.worked;
    const madeForYou = await this.collectMadeForYou(warnings);
    const partnerWorked = await this.collectPartnerGraph(
      profile,
      related,
      warnings,
    );
    await this.collectRelatedTopTracks(
      related,
      weights,
      candidates,
      deepCuts,
      warnings,
      partnerWorked,
      localArtistKeys,
      anchorKeys,
    );

    const engines: string[] = [];
    if (radioWorked) engines.push("Spotify Radio & Mixes");
    if (partnerWorked) engines.push("Partner Graph");
    if (profile.collabGraph.size > 0) engines.push("Collab Network");

    const artistCandidates = this.finalizeArtists(
      [...related.values()],
      weights,
      localArtistKeys,
      anchorKeys,
    );

    return {
      version: CACHE_VERSION,
      generatedAt: Date.now(),
      expiresAt: Date.now() + CACHE_TTL_MS,
      engines,
      warnings: unique(warnings).slice(0, 24),
      anchors: profile.anchors,
      candidates: [...candidates.values()]
        .map((track) => ({ ...track, reason: trackReason(track) }))
        .slice(0, MAX_MIX_CANDIDATES),
      artists: artistCandidates,
      deepCuts: [...deepCuts.values()]
        .map((track) => ({ ...track, reason: trackReason(track) }))
        .slice(0, MAX_DEEP_CUTS),
      mixes: radio.mixes,
      madeForYou,
      stats: {
        localTracks: profile.localTracks.length,
        likedTracks: profile.likedIds.size,
        candidates: candidates.size,
      },
    };
  }

  private buildTasteProfile(): TasteProfile {
    const localTracks = this.deps.store.getTracks();
    const stats = this.deps.stats.get();
    const liked = this.loadSpotifyLiked();
    const likedPlaylist = this.deps.playlists
      .getAll()
      .find(
        (playlist) =>
          playlist.id === "liked-songs" ||
          playlist.name.trim().toLocaleLowerCase() === "liked songs",
      );
    const likedPaths = new Set(liked.paths);
    for (const trackPath of likedPlaylist?.trackPaths ?? []) {
      likedPaths.add(path.resolve(trackPath));
    }
    const localByPath = new Map(
      localTracks.map((track) => [path.resolve(track.path), track]),
    );

    const recentDays = new Set<string>();
    const today = new Date();
    for (let index = 0; index < RECENT_DAYS; index += 1) {
      recentDays.add(
        localDayKey(
          new Date(
            today.getFullYear(),
            today.getMonth(),
            today.getDate() - index,
          ),
        ),
      );
    }
    const recentSeconds = new Map<string, number>();
    for (const dayKey of recentDays) {
      const day = stats.days[dayKey];
      if (!day) continue;
      for (const [trackPath, seconds] of Object.entries(day.tracks)) {
        const key = path.resolve(trackPath);
        recentSeconds.set(key, (recentSeconds.get(key) ?? 0) + seconds);
      }
    }

    const eligibleRecent = [...recentSeconds.entries()]
      .flatMap(([trackPath, seconds]) => {
        const track = localByPath.get(trackPath);
        return track ? [{ track, seconds }] : [];
      })
      .filter(({ track }) => {
        const stat = stats.tracks[path.resolve(track.path)];
        return (
          likedPaths.has(path.resolve(track.path)) ||
          (stat?.playCount ?? 0) >= MIN_PLAYS
        );
      });
    const recentTracks = [...eligibleRecent]
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, MAX_RECENT_TRACKS);

    // Aggregate the whole 30-day window per artist, not just the ten loudest
    // tracks: an artist with many medium plays still belongs in the taste
    // vector.
    const recentArtists = new Map<
      string,
      { name: string; seconds: number; plays: number; tracks: number }
    >();
    for (const { track, seconds } of eligibleRecent) {
      const durationSeconds = Math.max(30, track.durationMs / 1000);
      const plays = Math.max(1, Math.round(seconds / durationSeconds));
      splitArtists(track.artist).forEach((name, artistIndex) => {
        const key = artistKey(name);
        if (!key) return;
        const credit = artistIndex === 0 ? 1 : 0.55;
        const entry = recentArtists.get(key) ?? {
          name,
          seconds: 0,
          plays: 0,
          tracks: 0,
        };
        entry.seconds += seconds * credit;
        entry.plays += plays * credit;
        entry.tracks += 1;
        recentArtists.set(key, entry);
      });
    }

    interface ArtistTally {
      name: string;
      weight: number;
      playSeconds: number;
      likedTracks: number;
      recentPlays: number;
      trackCount: number;
      sources: Set<DiscoverSource>;
    }
    const artists = new Map<string, ArtistTally>();
    const bump = (
      name: string,
      weight: number,
      source: DiscoverSource,
      likedCount: number,
      seconds: number,
      plays: number,
    ) => {
      const key = artistKey(name);
      if (!key) return;
      let tally = artists.get(key);
      if (!tally) {
        tally = {
          name,
          weight: 0,
          playSeconds: 0,
          likedTracks: 0,
          recentPlays: 0,
          trackCount: 0,
          sources: new Set(),
        };
        artists.set(key, tally);
      }
      tally.weight += weight;
      tally.playSeconds += seconds;
      tally.likedTracks += likedCount;
      tally.recentPlays += plays;
      tally.trackCount += 1;
      tally.sources.add(source);
    };

    // Only the newest 40 likes define the current taste. Each like is worth
    // more than a single recent play so the "liked right now" signal wins.
    const newestLikes = liked.items.slice(0, MAX_LIKED_ANCHORS);
    newestLikes.forEach((item, index) => {
      const names = splitArtists(item.artist);
      const recency = 120 + (MAX_LIKED_ANCHORS - index) * 4;
      names.forEach((name, artistIndex) => {
        bump(
          name,
          recency * (artistIndex === 0 ? 1 : 0.55),
          "liked",
          1,
          0,
          0,
        );
      });
    });

    for (const entry of [...recentArtists.values()]
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, 10)) {
      bump(
        entry.name,
        entry.seconds,
        "recent",
        0,
        entry.seconds,
        entry.plays,
      );
    }

    const anchors: DiscoverAnchor[] = [...artists.values()]
      .sort((a, b) => b.weight - a.weight || b.trackCount - a.trackCount)
      .slice(0, MAX_ANCHOR_ARTISTS)
      .map((tally) => ({
        name: tally.name,
        weight: Math.round(tally.weight),
        playSeconds: Math.round(tally.playSeconds),
        likedTracks: tally.likedTracks,
        recentPlays: Math.round(tally.recentPlays),
        trackCount: tally.trackCount,
        sources: sourceList(tally.sources),
      }));

    const collabGraph = new Map<string, Map<string, number>>();
    for (const track of localTracks) {
      const trackPath = path.resolve(track.path);
      const stat = stats.tracks[trackPath];
      if (
        !likedPaths.has(trackPath) &&
        (stat?.playCount ?? 0) < MIN_PLAYS
      ) {
        continue;
      }
      const names = splitArtists(track.artist);
      if (names.length < 2) continue;
      for (const anchorName of names) {
        const anchorKeyValue = artistKey(anchorName);
        if (!anchors.some((anchor) => artistKey(anchor.name) === anchorKeyValue)) {
          continue;
        }
        let guests = collabGraph.get(anchorKeyValue);
        if (!guests) {
          guests = new Map();
          collabGraph.set(anchorKeyValue, guests);
        }
        for (const guest of names) {
          if (artistKey(guest) === anchorKeyValue) continue;
          guests.set(guest, (guests.get(guest) ?? 0) + 1);
        }
      }
    }

    const anchorTracks: AnchorTrack[] = [];
    const likedSeeds = this.pickLikedAnchorTracks(newestLikes);
    const recentSeeds = this.pickRecentAnchorTracks(recentTracks);
    for (const track of [...likedSeeds, ...recentSeeds]) {
      if (
        anchorTracks.some(
          (existing) =>
            (existing.id && track.id && existing.id === track.id) ||
            (spotifyKey(existing.title) === spotifyKey(track.title) &&
              artistKey(existing.artist) === artistKey(track.artist)),
        )
      ) {
        continue;
      }
      anchorTracks.push(track);
    }

    const radioSeeds: RadioSeed[] = [];
    for (const track of anchorTracks) {
      const primary = splitArtists(track.artist)[0] ?? track.artist;
      if (track.id) {
        radioSeeds.push({
          kind: "track",
          id: track.id,
          name: track.title,
          anchorArtist: primary,
          weight: track.weight,
        });
      } else {
        radioSeeds.push({
          kind: "artist",
          id: "",
          name: primary,
          anchorArtist: primary,
          weight: track.weight,
        });
      }
    }
    if (radioSeeds.length < MAX_RADIO_SEEDS) {
      for (const anchor of anchors) {
        if (radioSeeds.some((seed) => artistKey(seed.anchorArtist) === artistKey(anchor.name))) {
          continue;
        }
        radioSeeds.push({
          kind: "artist",
          id: "",
          name: anchor.name,
          anchorArtist: anchor.name,
          weight: anchor.weight,
        });
        if (radioSeeds.length >= MAX_RADIO_SEEDS) break;
      }
    }

    return {
      anchors,
      anchorTracks,
      radioSeeds: radioSeeds.slice(0, MAX_RADIO_SEEDS),
      localTracks,
      likedPaths,
      likedIds: liked.ids,
      collabGraph,
      topTracks: recentTracks.map(({ track }) => track),
    };
  }

  private pickLikedAnchorTracks(items: LikedItem[]): AnchorTrack[] {
    const picked: AnchorTrack[] = [];
    const perArtist = new Map<string, number>();
    for (const item of items) {
      const primary = splitArtists(item.artist)[0] ?? item.artist;
      const key = artistKey(primary);
      if ((perArtist.get(key) ?? 0) >= 2) continue;
      perArtist.set(key, (perArtist.get(key) ?? 0) + 1);
      picked.push({
        id: item.id,
        title: item.title,
        artist: item.artist,
        album: item.album,
        coverUrl: item.coverUrl,
        durationMs: item.durationMs,
        source: "liked",
        weight: 2,
      });
      if (picked.length >= 4) break;
    }
    return picked;
  }

  private pickRecentAnchorTracks(
    entries: Array<{ track: TrackRecord; seconds: number }>,
  ): AnchorTrack[] {
    const picked: AnchorTrack[] = [];
    const perArtist = new Map<string, number>();
    for (const { track, seconds } of entries) {
      const primary = splitArtists(track.artist)[0] ?? track.artist;
      const key = artistKey(primary);
      if ((perArtist.get(key) ?? 0) >= 2) continue;
      perArtist.set(key, (perArtist.get(key) ?? 0) + 1);
      picked.push({
        id: track.spotifyTrackId?.trim() ?? "",
        title: track.title,
        artist: track.artist,
        album: track.album,
        coverUrl: null,
        durationMs: track.durationMs,
        source: "recent",
        weight: 1.5,
      });
      if (picked.length >= 4) break;
    }
    return picked;
  }

  private async collectRadio(
    profile: TasteProfile,
    weights: Map<string, number>,
    related: Map<string, ArtistSeed>,
    candidates: Map<string, DiscoverTrack>,
    warnings: string[],
  ): Promise<{ worked: boolean; mixes: DiscoverRadioMixSummary[] }> {
    const mixes: Array<{ mix: SpotifyRadioMix; seed: RadioSeed }> = [];
    for (const seed of profile.radioSeeds) {
      await delay(SPOTIFY_GAP_MS);
      try {
        const seedUri = await this.resolveRadioSeed(seed, warnings);
        if (!seedUri) continue;
        const mix = await this.deps.spotify.radioForSeed(seedUri);
        if (!mix || mix.tracks.length === 0) continue;
        mixes.push({ mix, seed });
      } catch (error) {
        warnings.push(
          `Spotify radio failed for ${seed.anchorArtist}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (mixes.length === 0) return { worked: false, mixes: [] };

    const entries = new Map<string, RadioEntry>();
    for (const { mix, seed } of mixes) {
      const limit = Math.min(mix.tracks.length, MAX_RADIO_TRACKS_PER_MIX);
      for (let index = 0; index < limit; index += 1) {
        const track = mix.tracks[index];
        if (!track?.id) continue;
        const existing = entries.get(track.id);
        if (existing) {
          existing.count += 1;
          existing.seedArtists.add(seed.anchorArtist);
          existing.position = Math.min(existing.position, index);
          existing.coverUrl = existing.coverUrl ?? mix.coverUrl;
          continue;
        }
        entries.set(track.id, {
          id: track.id,
          count: 1,
          seedArtists: new Set([seed.anchorArtist]),
          position: index,
          fallback: track,
          coverUrl: mix.coverUrl,
        });
      }
    }

    const disliked = new Set(this.loadFeedback().dislikedTrackKeys);
    const localTracks = profile.localTracks;
    const ordered = [...entries.values()]
      .filter((entry) => !profile.likedIds.has(entry.id))
      .filter((entry) => !disliked.has(`spotify:${entry.id}`))
      // A seed artist's own tracks show up in every one of its radio mixes;
      // that overlap is self-reference, not a new discovery.
      .filter(
        (entry) =>
          !isAnchorArtist(splitArtists(entry.fallback.artist), weights),
      )
      .filter(
        (entry) =>
          !isSpotifyTrackOnPC(
            {
              id: entry.id,
              title: entry.fallback.title,
              artist: entry.fallback.artist,
              durationMs: entry.fallback.durationMs,
            },
            localTracks,
          ),
      )
      .sort(
        (a, b) =>
          b.count - a.count ||
          a.position - b.position ||
          a.id.localeCompare(b.id),
      )
      .slice(0, MAX_RADIO_CANDIDATES);

    const metadata = await this.fetchRadioMetadata(ordered, warnings);
    for (const entry of ordered) {
      const meta = metadata.get(entry.id) ?? null;
      const candidate = toRadioCandidate(entry, meta, weights);
      if (!candidate) continue;
      const credited =
        candidate.artists.length > 0
          ? candidate.artists
          : splitArtists(candidate.artist);
      if (isAnchorArtist(credited, weights)) continue;
      // The embed playlist leaves title/artist empty for some rows, so the
      // first-pass local/liked filter cannot see them. Re-check with the
      // per-track metadata before admitting the candidate.
      if (profile.likedIds.has(candidate.id)) continue;
      if (disliked.has(`spotify:${candidate.id}`)) continue;
      if (
        isSpotifyTrackOnPC(
          {
            id: candidate.id,
            title: candidate.title,
            artist: candidate.artist,
            artists: candidate.artists,
            durationMs: candidate.durationMs,
          },
          localTracks,
        )
      ) {
        continue;
      }
      mergeCandidate(candidates, candidate);

      const primary = candidate.artists[0] ?? candidate.artist;
      if (!primary) continue;
      mergeArtist(related, {
        key: artistKey(primary),
        id: null,
        name: primary,
        imageUrl: null,
        sources: ["radio"],
        seedArtists: [...entry.seedArtists],
        similarity: clamp(0.55 + entry.count * 0.15, 0, 1),
      });
    }

    const summaries: DiscoverRadioMixSummary[] = [];
    const seenMixes = new Set<string>();
    for (const { mix, seed } of mixes) {
      if (!mix.playlistId || seenMixes.has(mix.playlistId)) continue;
      seenMixes.add(mix.playlistId);
      summaries.push({
        id: mix.playlistId,
        name: mix.name || `${seed.anchorArtist} Radio`,
        description: mix.description,
        coverUrl: mix.coverUrl,
        seedArtist: seed.anchorArtist,
        trackCount: mix.tracks.length,
        kind: "radio",
        format: "inspiredby-mix",
      });
    }
    return { worked: true, mixes: summaries };
  }

  /**
   * The signed-in account's Spotify "Made For You" shelf. These are the real
   * Spotify playlists, not generated candidates: Daily Mix 1–6, Discover
   * Weekly and Release Radar. Only summaries are stored in the cache; tracks
   * resolve on demand through `getRadioMix`.
   */
  private async collectMadeForYou(
    warnings: string[],
  ): Promise<DiscoverRadioMixSummary[]> {
    try {
      const mixes = await this.deps.spotify.madeForYou();
      return mixes.map((mix) => ({
        id: mix.playlistId,
        name: mix.name,
        description: mix.description,
        coverUrl: mix.coverUrl,
        seedArtist: "",
        trackCount: mix.trackCount,
        kind: "made-for-you" as const,
        format: mix.format,
      }));
    } catch (error) {
      warnings.push(
        `Spotify made-for-you failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return [];
    }
  }

  private async resolveRadioSeed(
    seed: RadioSeed,
    warnings: string[],
  ): Promise<string | null> {
    if (seed.kind === "track" && seed.id) {
      return `spotify:track:${seed.id}`;
    }
    if (seed.kind === "artist" && seed.id) {
      return `spotify:artist:${seed.id}`;
    }
    if (seed.kind === "track") {
      const track = await this.resolveSpotifyTrack(
        seed.name,
        seed.anchorArtist,
        warnings,
      );
      if (track?.id) return `spotify:track:${track.id}`;
    }
    const artist = await this.resolveSpotifyArtist(
      seed.kind === "track" ? seed.anchorArtist : seed.name,
      warnings,
    );
    return artist?.id ? `spotify:artist:${artist.id}` : null;
  }

  private async fetchRadioMetadata(
    entries: RadioEntry[],
    warnings: string[],
  ): Promise<Map<string, SpotifyCatalogTrack>> {
    const map = new Map<string, SpotifyCatalogTrack>();
    const queue = entries.slice(0, MAX_RADIO_METADATA);
    let index = 0;
    const workers = Array.from(
      { length: Math.min(RADIO_METADATA_CONCURRENCY, queue.length) },
      async () => {
        while (index < queue.length) {
          const entry = queue[index];
          index += 1;
          if (!entry) continue;
          try {
            const meta = await this.deps.spotify.trackMetadata(entry.id);
            if (meta) map.set(entry.id, meta);
          } catch (error) {
            warnings.push(
              `Spotify metadata failed for ${entry.id}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      },
    );
    await Promise.all(workers);
    return map;
  }

  private async collectPartnerGraph(
    profile: TasteProfile,
    related: Map<string, ArtistSeed>,
    warnings: string[],
  ): Promise<boolean> {
    let worked = false;
    for (const anchor of profile.anchors.slice(0, MAX_PARTNER_ANCHORS)) {
      await delay(SPOTIFY_GAP_MS);
      const artist = await this.resolveSpotifyArtist(anchor.name, warnings);
      if (!artist) continue;
      const overview = await this.spotifyOverview(artist.id, warnings);
      if (!overview) continue;
      worked = true;

      const anchorTopPlaycount = Math.max(
        0,
        ...overview.topTracks.map((track) => track.playcount ?? 0),
      );

      // Anchor top tracks are the songs the user already knows; the feed
      // should spend its slots on adjacent artists instead.
      overview.related.forEach((relatedArtist, index) => {
        mergeArtist(related, {
          key: artistKey(relatedArtist.name),
          id: relatedArtist.id,
          name: relatedArtist.name,
          imageUrl: relatedArtist.imageUrl,
          sources: ["spotify"],
          seedArtists: [anchor.name],
          similarity: 1 - index / Math.max(1, overview.related.length),
          topPlaycount: anchorTopPlaycount,
        });
      });

      const guests = profile.collabGraph.get(artistKey(anchor.name));
      if (guests) {
        const ranked = [...guests.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 5);
        for (const [guest, count] of ranked) {
          mergeArtist(related, {
            key: artistKey(guest),
            id: null,
            name: guest,
            imageUrl: null,
            sources: ["collab"],
            seedArtists: [anchor.name],
            similarity: 0.88 + Math.min(3, count) * 0.03,
          });
        }
      }
    }
    return worked;
  }

  private async collectRelatedTopTracks(
    related: Map<string, ArtistSeed>,
    weights: Map<string, number>,
    candidates: Map<string, DiscoverTrack>,
    deepCuts: Map<string, DiscoverTrack>,
    warnings: string[],
    spotifyWorked: boolean,
    localArtistKeys: Set<string>,
    anchorKeys: Set<string>,
  ): Promise<void> {
    if (!spotifyWorked) return;
    const ranked = [...related.values()]
      .filter((artist) => {
        const key = artistKey(artist.name);
        return (
          !artist.filtered &&
          !localArtistKeys.has(key) &&
          !anchorKeys.has(key) &&
          artist.seedArtists.length > 0
        );
      })
      .sort((a, b) => {
        const score = (seed: ArtistSeed) =>
          seed.similarity * 0.65 +
          Math.min(1, anchorShare(seed.seedArtists, weights) * 2.5) * 0.35;
        return score(b) - score(a);
      })
      .slice(0, MAX_RELATED_ARTISTS);

    for (const seed of ranked) {
      let spotifyArtistId = seed.id;
      if (!spotifyArtistId) {
        await delay(SPOTIFY_GAP_MS);
        const artist = await this.resolveSpotifyArtist(seed.name, warnings);
        spotifyArtistId = artist?.id ?? null;
        if (artist?.imageUrl) seed.imageUrl = artist.imageUrl;
      }
      if (!spotifyArtistId) continue;

      await delay(SPOTIFY_GAP_MS);
      const overview = await this.spotifyOverview(spotifyArtistId, warnings);
      if (!overview) continue;
      if (overview.artist?.imageUrl) seed.imageUrl = overview.artist.imageUrl;

      const relatedTopPlaycount = Math.max(
        0,
        ...overview.topTracks.map((track) => track.playcount ?? 0),
      );
      if (
        seed.topPlaycount &&
        relatedTopPlaycount > 0 &&
        relatedTopPlaycount > seed.topPlaycount * MAINSTREAM_RATIO
      ) {
        seed.filtered = true;
        continue;
      }

      for (const track of overview.topTracks.slice(0, 3)) {
        mergeCandidate(
          candidates,
          toTrackCandidate(track, {
            sources: seed.sources,
            anchors: seed.seedArtists,
            similarity: seed.similarity,
          }),
        );
      }
      for (const track of overview.topTracks.slice(4, 9)) {
        mergeCandidate(
          deepCuts,
          toTrackCandidate(track, {
            sources: [...seed.sources, "deep-cut"],
            anchors: seed.seedArtists,
            similarity: seed.similarity * 0.9,
          }),
        );
      }
    }
  }

  private async resolveSpotifyArtist(
    name: string,
    warnings: string[],
  ): Promise<SpotifyArtistSummary | null> {
    const key = artistKey(name);
    if (this.artistSearchCache.has(key)) {
      return this.artistSearchCache.get(key) ?? null;
    }
    try {
      const result = await this.deps.spotify.search(name);
      const artist =
        result.artists.find((item) => areArtistsMatching(item.name, name)) ??
        null;
      this.artistSearchCache.set(key, artist);
      if (!artist) {
        warnings.push(`Spotify could not resolve ${name}.`);
      }
      return artist;
    } catch (error) {
      warnings.push(
        `Spotify could not resolve ${name}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      this.artistSearchCache.set(key, null);
      return null;
    }
  }

  private async spotifyOverview(
    artistId: string,
    warnings: string[],
  ): Promise<
    Awaited<ReturnType<SpotifyCatalogService["discoverArtist"]>> | null
  > {
    if (this.overviewCache.has(artistId)) {
      return this.overviewCache.get(artistId) ?? null;
    }
    try {
      const overview = await this.deps.spotify.discoverArtist(artistId);
      this.overviewCache.set(artistId, overview);
      return overview;
    } catch (error) {
      warnings.push(
        `Spotify artist ${artistId} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      this.overviewCache.set(artistId, null);
      return null;
    }
  }

  private async resolveSpotifyTrack(
    title: string,
    artist: string,
    warnings: string[],
  ): Promise<SpotifyCatalogTrack | null> {
    const key = `${spotifyKey(title)}|${artistKey(artist)}`;
    if (this.trackSearchCache.has(key)) {
      return this.trackSearchCache.get(key) ?? null;
    }
    try {
      const result = await this.deps.spotify.search(`${title} ${artist}`);
      const match =
        result.tracks.find(
          (track) =>
            spotifyKey(track.title) === spotifyKey(title) &&
            (track.artists.length > 0
              ? track.artists
              : splitArtists(track.artist)
            ).some((name) => areArtistsMatching(name, artist)),
        ) ?? null;
      this.trackSearchCache.set(key, match);
      return match;
    } catch (error) {
      warnings.push(
        `Spotify search failed for ${title}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      this.trackSearchCache.set(key, null);
      return null;
    }
  }

  private finalizeArtists(
    seeds: ArtistSeed[],
    weights: Map<string, number>,
    localArtistKeys: Set<string>,
    anchorKeys: Set<string>,
  ): DiscoverArtist[] {
    const byKey = new Map<string, DiscoverArtist>();
    for (const seed of seeds) {
      const key = artistKey(seed.name);
      if (
        !key ||
        seed.filtered ||
        localArtistKeys.has(key) ||
        anchorKeys.has(key)
      ) {
        continue;
      }
      const existing = byKey.get(key);
      if (existing) {
        existing.sources = sourceList([...existing.sources, ...seed.sources]);
        existing.seedArtists = unique([
          ...existing.seedArtists,
          ...seed.seedArtists,
        ]);
        existing.similarityScore = Math.max(
          existing.similarityScore,
          seed.similarity,
        );
        existing.imageUrl = existing.imageUrl ?? seed.imageUrl;
        existing.id = existing.id ?? seed.id;
        existing.score = artistScore(existing, weights);
        existing.reason = artistReason(existing);
        continue;
      }
      const artist: DiscoverArtist = {
        key,
        id: seed.id,
        name: seed.name,
        imageUrl: seed.imageUrl,
        reason: "",
        sources: sourceList(seed.sources),
        seedArtists: unique(seed.seedArtists),
        similarityScore: clamp(seed.similarity, 0, 1),
        score: 0,
      };
      artist.score = artistScore(artist, weights);
      artist.reason = artistReason(artist);
      byKey.set(key, artist);
    }
    return [...byKey.values()]
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, 18);
  }

  private finalize(cache: DiscoverCacheFile): DiscoverPayload {
    const feedback = this.loadFeedback();
    const dislikedTracks = new Set(feedback.dislikedTrackKeys);
    const skippedTracks = new Set(feedback.skippedTrackKeys);
    const localTracks = this.deps.store.getTracks();
    const liked = this.loadSpotifyLiked();
    const weights = anchorWeightMap(cache.anchors);

    const finalizeTrack = (raw: DiscoverTrack): DiscoverTrack | null => {
      if (!raw.title.trim() || !raw.artist.trim()) return null;
      if (dislikedTracks.has(raw.key)) return null;
      if (raw.id && liked.ids.has(raw.id)) return null;
      const local = isSpotifyTrackOnPC(
        {
          id: raw.id || undefined,
          title: raw.title,
          artist: raw.artist,
          artists: raw.artists,
          durationMs: raw.durationMs,
        },
        localTracks,
      );
      if (local) return null;

      const penalty = skippedTracks.has(raw.key) ? 0.55 : 1;
      const overlap = candidateOverlap(raw, weights);
      const similarity = clamp(raw.similarityScore * penalty, 0, 1);
      const freshness = freshnessScore(raw.releaseDate);
      const obscurity = obscurityScore(raw);
      const score =
        neutralScore(overlap, similarity, freshness, obscurity) *
        sourcePenalty(raw);
      return {
        ...raw,
        reason: trackReason(raw),
        overlapScore: overlap,
        similarityScore: similarity,
        freshnessScore: freshness,
        obscurityScore: obscurity,
        score,
      };
    };

    const dedupe = (tracks: DiscoverTrack[]): DiscoverTrack[] => {
      const byFamily = new Map<string, DiscoverTrack>();
      for (const track of tracks) {
        const primary = track.artists[0] ?? track.artist;
        const family = `${titleFamilyKey(track.title)}|${artistKey(primary)}`;
        const existing = byFamily.get(family);
        if (!existing || track.score > existing.score) {
          byFamily.set(family, track);
        }
      }
      return [...byFamily.values()];
    };

    const tracks = dedupe(
      cache.candidates
        .map(finalizeTrack)
        .filter((track): track is DiscoverTrack => Boolean(track)),
    )
      .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
      .slice(0, MAX_MIX_CANDIDATES);
    const capByArtist = (
      tracks: DiscoverTrack[],
      perArtist: number,
      limit: number,
    ): DiscoverTrack[] => {
      const counts = new Map<string, number>();
      const capped: DiscoverTrack[] = [];
      for (const track of tracks) {
        const primary = artistKey(track.artists[0] ?? track.artist);
        if ((counts.get(primary) ?? 0) >= perArtist) continue;
        counts.set(primary, (counts.get(primary) ?? 0) + 1);
        capped.push(track);
        if (capped.length >= limit) break;
      }
      return capped;
    };

    const deepCuts = capByArtist(
      dedupe(
        cache.deepCuts
          .map(finalizeTrack)
          .filter((track): track is DiscoverTrack => Boolean(track)),
      ).sort(
        (a, b) => b.score - a.score || a.title.localeCompare(b.title),
      ),
      2,
      MAX_DEEP_CUTS,
    );

    return {
      version: CACHE_VERSION,
      generatedAt: cache.generatedAt,
      expiresAt: cache.expiresAt,
      engines: cache.engines,
      warnings: cache.warnings,
      anchors: cache.anchors,
      tracks,
      artists: cache.artists,
      deepCuts,
      mixes: cache.mixes,
      madeForYou: cache.madeForYou,
      stats: {
        ...cache.stats,
        candidates: tracks.length,
      },
    };
  }

  private loadSpotifyLiked(): {
    items: LikedItem[];
    ids: Set<string>;
    paths: Set<string>;
  } {
    const parsed = readJson<SpotifyLikedCacheFile>(this.spotifyLikedFile);
    const items: LikedItem[] = [];
    const ids = new Set<string>();
    const paths = new Set<string>();
    for (const item of parsed?.items ?? []) {
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const artist = typeof item.artist === "string" ? item.artist.trim() : "";
      if (!id || !title || !artist) continue;
      ids.add(id);
      const localPath =
        typeof item.localPath === "string" && item.localPath.trim()
          ? path.resolve(item.localPath)
          : null;
      if (localPath) paths.add(localPath);
      items.push({
        id,
        title,
        artist,
        album: typeof item.album === "string" ? item.album.trim() : "",
        durationMs:
          typeof item.durationMs === "number" ? item.durationMs : 0,
        coverUrl:
          typeof item.coverUrl === "string" && item.coverUrl.trim()
            ? item.coverUrl
            : null,
        addedAt:
          typeof item.addedAt === "number" && Number.isFinite(item.addedAt)
            ? item.addedAt
            : 0,
        localPath,
      });
    }
    items.sort((a, b) => b.addedAt - a.addedAt || a.title.localeCompare(b.title));
    return { items, ids, paths };
  }
}
