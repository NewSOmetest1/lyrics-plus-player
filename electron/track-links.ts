import type { LibraryStore } from "./store";
import type { TrackRecord } from "./types";
import {
  resolveGeniusAlbumUrl,
  resolveGeniusArtistUrl,
  resolveGeniusTrackUrl,
  resolveSpotifyTrackUrl,
} from "./lyrics";

export type TrackLinkService = "spotify" | "genius";

interface CachedLink {
  url: string | null;
  expiresAt: number;
}

const SUCCESS_TTL_MS = 30 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 512;
const LOOKUP_TIMEOUT_MS: Record<TrackLinkService, number> = {
  spotify: 8_000,
  genius: 10_000,
};
const linkCache = new Map<string, CachedLink>();

function cacheKey(track: TrackRecord, service: TrackLinkService): string {
  return [
    service,
    track.spotifyTrackId ?? "",
    track.title,
    track.artist,
    track.album,
    String(Math.round(track.durationMs)),
  ].join("\u0000");
}

function remember(key: string, url: string | null): void {
  linkCache.delete(key);
  linkCache.set(key, {
    url,
    expiresAt: Date.now() + (url ? SUCCESS_TTL_MS : MISS_TTL_MS),
  });
  while (linkCache.size > MAX_CACHE_ENTRIES) {
    const oldest = linkCache.keys().next().value;
    if (oldest === undefined) break;
    linkCache.delete(oldest);
  }
}

interface TimedLookup {
  url: string | null;
  timedOut: boolean;
}

/**
 * Bound the share-menu lookup. The Spotify auth helper can open a hidden
 * browser window and take tens of seconds; the menu must not wait that long.
 * The underlying promise keeps running so a late token can still warm the
 * cache for the next open.
 */
function lookupWithTimeout(
  lookup: Promise<string | null>,
  timeoutMs: number,
): Promise<TimedLookup> {
  let timer: NodeJS.Timeout | null = null;
  return new Promise((resolve) => {
    timer = setTimeout(() => {
      timer = null;
      resolve({ url: null, timedOut: true });
    }, timeoutMs);
    lookup.then(
      (url) => {
        if (timer) clearTimeout(timer);
        timer = null;
        resolve({ url, timedOut: false });
      },
      () => {
        if (timer) clearTimeout(timer);
        timer = null;
        resolve({ url: null, timedOut: false });
      },
    );
  });
}

export async function resolveTrackLink(
  store: LibraryStore,
  track: TrackRecord,
  service: TrackLinkService,
  force = false,
): Promise<string | null> {
  const key = cacheKey(track, service);
  const cached = linkCache.get(key);
  if (!force && cached && cached.expiresAt > Date.now()) return cached.url;

  const lookup =
    service === "spotify"
      ? resolveSpotifyTrackUrl(store, track)
      : resolveGeniusTrackUrl(track);
  const result = await lookupWithTimeout(
    lookup,
    LOOKUP_TIMEOUT_MS[service],
  );

  if (result.timedOut) {
    // Cache a late success even though this menu render already moved on.
    void lookup
      .then((url) => {
        if (url) remember(key, url);
      })
      .catch(() => undefined);
    throw new Error(`${service} lookup timed out`);
  }

  remember(key, result.url);
  return result.url;
}

export function isTrackLinkService(
  value: unknown,
): value is TrackLinkService {
  return value === "spotify" || value === "genius";
}

interface AlbumLinkRequest {
  id?: unknown;
  title?: unknown;
  artist?: unknown;
  spotifyUrl?: unknown;
}

export interface AlbumLinkTarget {
  id: string;
  title: string;
  artist: string;
  spotifyUrl: string | null;
}

interface ArtistLinkRequest {
  id?: unknown;
  name?: unknown;
  spotifyUrl?: unknown;
}

export interface ArtistLinkTarget {
  id: string;
  name: string;
  spotifyUrl: string | null;
}

function albumCacheKey(album: AlbumLinkTarget, service: TrackLinkService): string {
  return ["album", service, album.id, album.title, album.artist].join("\u0000");
}

export function albumFromLinkRequest(input: unknown): AlbumLinkTarget | null {
  if (!input || typeof input !== "object") return null;
  const request = input as AlbumLinkRequest;
  const title = text(request.title);
  const artist = text(request.artist);
  const id = text(request.id);
  if (!title && !artist && !id) return null;
  return {
    id,
    title: title || "Unknown album",
    artist,
    spotifyUrl: text(request.spotifyUrl) || null,
  };
}

export async function resolveAlbumLink(
  album: AlbumLinkTarget,
  service: TrackLinkService,
  force = false,
): Promise<string | null> {
  const key = albumCacheKey(album, service);
  const cached = linkCache.get(key);
  if (!force && cached && cached.expiresAt > Date.now()) return cached.url;

  if (service === "spotify") {
    const direct = album.spotifyUrl?.trim();
    if (direct && /^https?:\/\/open\.spotify\.com\/album\/[A-Za-z0-9]{22}/.test(direct)) {
      remember(key, direct);
      return direct;
    }
    const id = album.id.trim();
    const url = /^[A-Za-z0-9]{22}$/.test(id) ? `https://open.spotify.com/album/${id}` : null;
    remember(key, url);
    return url;
  }

  const lookup = resolveGeniusAlbumUrl(album);
  const result = await lookupWithTimeout(lookup, LOOKUP_TIMEOUT_MS.genius);
  if (result.timedOut) {
    void lookup.then((url) => { if (url) remember(key, url); }).catch(() => undefined);
    throw new Error("genius lookup timed out");
  }
  remember(key, result.url);
  return result.url;
}

function artistCacheKey(artist: ArtistLinkTarget, service: TrackLinkService): string {
  return ["artist", service, artist.id, artist.name].join("\u0000");
}

export function artistFromLinkRequest(input: unknown): ArtistLinkTarget | null {
  if (!input || typeof input !== "object") return null;
  const request = input as ArtistLinkRequest;
  const name = text(request.name);
  const id = text(request.id);
  if (!name && !id) return null;
  return {
    id,
    name: name || "Unknown artist",
    spotifyUrl: text(request.spotifyUrl) || null,
  };
}

export async function resolveArtistLink(
  artist: ArtistLinkTarget,
  service: TrackLinkService,
  force = false,
): Promise<string | null> {
  const key = artistCacheKey(artist, service);
  const cached = linkCache.get(key);
  if (!force && cached && cached.expiresAt > Date.now()) return cached.url;

  if (service === "spotify") {
    const direct = artist.spotifyUrl?.trim();
    if (direct && /^https?:\/\/open\.spotify\.com\/artist\/[A-Za-z0-9]{22}/.test(direct)) {
      remember(key, direct);
      return direct;
    }
    const id = artist.id.trim();
    const url = /^[A-Za-z0-9]{22}$/.test(id) ? `https://open.spotify.com/artist/${id}` : null;
    remember(key, url);
    return url;
  }

  const lookup = resolveGeniusArtistUrl(artist.name);
  const result = await lookupWithTimeout(lookup, LOOKUP_TIMEOUT_MS.genius);
  if (result.timedOut) {
    void lookup.then((url) => { if (url) remember(key, url); }).catch(() => undefined);
    throw new Error("genius lookup timed out");
  }
  remember(key, result.url);
  return result.url;
}

interface TrackLinkRequest {
  id?: unknown;
  title?: unknown;
  artist?: unknown;
  album?: unknown;
  durationMs?: unknown;
  spotifyTrackId?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Build a searchable track record from the renderer payload. Library tracks
 * are read back from the store so stale renderer metadata cannot win; virtual
 * stream rows fall back to the payload itself.
 */
export function trackFromLinkRequest(
  store: LibraryStore,
  input: unknown,
): TrackRecord | null {
  if (!input || typeof input !== "object") return null;
  const request = input as TrackLinkRequest;
  const spotifyTrackId = text(request.spotifyTrackId) || null;

  if (typeof request.id === "number" && Number.isFinite(request.id)) {
    const existing = store.getTrack(request.id);
    if (existing) {
      return spotifyTrackId && !existing.spotifyTrackId
        ? { ...existing, spotifyTrackId }
        : existing;
    }
  }

  const title = text(request.title);
  const artist = text(request.artist);
  if (!title && !artist) return null;

  const durationMs =
    typeof request.durationMs === "number" && Number.isFinite(request.durationMs)
      ? Math.max(0, request.durationMs)
      : 0;

  return {
    id: -1,
    path: "",
    title: title || "Unknown track",
    artist,
    album: text(request.album),
    albumArtist: artist || null,
    spotifyTrackId,
    genre: null,
    year: null,
    trackNo: null,
    durationMs,
    format: "stream",
    bitrate: null,
    sampleRate: null,
    bitDepth: null,
    channels: null,
    fileSize: 0,
    fileName: "",
    modifiedAt: 0,
    coverPath: null,
    coverFullPath: null,
    hasEmbeddedLyrics: false,
    addedAt: 0,
  };
}

/** Only links produced by the resolver may be handed to the OS. */
export function isTrackServiceUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.hostname === "open.spotify.com") {
      return /^\/(track|album|artist)\/[A-Za-z0-9]{22}\/?$/.test(url.pathname);
    }
    if (url.hostname === "genius.com" || url.hostname === "www.genius.com") {
      return /^\/(?:albums\/[^/]+\/[^/]+|artists\/[^/]+|[^/]+-lyrics)\/?$/.test(url.pathname);
    }
    return false;
  } catch {
    return false;
  }
}
