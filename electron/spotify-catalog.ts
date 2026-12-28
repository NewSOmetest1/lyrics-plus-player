import { getSpotifyAccessToken, readSpotifyCookies } from "./spotify-auth.cjs";
import {
  SpotifyWebClient,
  type SpotifyWebDeps,
  type SpotifyWebRelease,
} from "./spotify-web";
import type { ArtistCacheStore } from "./artist-cache";
import type { LibraryStore } from "./store";
import type {
  SpotifyAlbumCatalog,
  SpotifyAlbumSummary,
  SpotifyArtistCatalog,
  SpotifyArtistSummary,
  SpotifyCatalogTrack,
  SpotifyLinkInfo,
  SpotifyLinkKind,
  SpotifySearchCatalog,
} from "./types";

const WEB_API = "https://api.spotify.com/v1";
const REQUEST_TIMEOUT_MS = 12_000;
const CACHE_MS = 10 * 60 * 1000;
const SEARCH_HASH =
  "dd78eaff943eba629ed70ee25517b9cea0dcaa41193e2592ae2727660b21892c";
const ASSISTED_SEARCH_HASH =
  "f78953bf9207d73493c27284103f5aeb6e728876d5793851bf79bc706127ff70";
const ARTIST_OVERVIEW_HASH =
  "eafb1620d783ece118e72fbfede2b0064483e029d3c1aafafa1c2de0e25a89e7";
const ALBUM_HASH =
  "0b6ce3511e1b02e4a40fa95440f992acbe85080eb308af9194322d708fc1914f";

interface ImageSource {
  url?: string;
  width?: number;
  height?: number;
}

interface WebArtist {
  id?: string;
  name?: string;
  genres?: string[];
  followers?: { total?: number };
  popularity?: number;
  images?: ImageSource[];
}

interface WebAlbum {
  id?: string;
  name?: string;
  album_type?: string;
  artists?: Array<{ name?: string }>;
  release_date?: string;
  release_date_precision?: string;
  images?: ImageSource[];
  total_tracks?: number;
}

interface WebTrack {
  id?: string;
  name?: string;
  artists?: Array<{ name?: string }>;
  album?: {
    id?: string;
    name?: string;
    images?: ImageSource[];
  };
  duration_ms?: number;
  track_number?: number;
  playcount?: number | string | null;
}

interface WebSavedSearch {
  artists?: { items?: WebArtist[] };
  albums?: { items?: WebAlbum[] };
  tracks?: { items?: WebTrack[] };
}

interface WebAlbumTracksPage {
  items?: WebTrack[];
  total?: number;
  offset?: number;
  limit?: number;
}

interface WebAlbumDetails extends WebAlbum {
  tracks?: WebAlbumTracksPage;
}

interface PartnerEntity {
  __typename?: string;
  uri?: string;
  name?: string;
  type?: string;
  id?: string;
  profile?: {
    name?: string;
    genres?: { items?: Array<{ name?: string }> };
  };
  genres?: { items?: Array<{ name?: string }> };
  visuals?: { avatarImage?: { sources?: ImageSource[] } };
  stats?: { followers?: number; monthlyListeners?: number };
  artists?: {
    items?: Array<{
      uri?: string;
      profile?: { name?: string };
    }>;
  };
  albumOfTrack?: {
    uri?: string;
    name?: string;
    coverArt?: { sources?: ImageSource[] };
    date?: { isoString?: string; precision?: string; year?: number };
  };
  coverArt?: { sources?: ImageSource[] };
  relatedContent?: {
    relatedArtists?: {
      totalCount?: number;
      items?: PartnerEntity[];
    };
  };
  date?: { isoString?: string; precision?: string; year?: number };
  tracks?: {
    totalCount?: number;
    items?: Array<{ track?: PartnerEntity }>;
  };
  tracksV2?: {
    totalCount?: number;
    items?: Array<{ track?: PartnerEntity }>;
  };
  duration?: { totalMilliseconds?: number };
  trackNumber?: number;
  playcount?: number | string | null;
  discography?: {
    topTracks?: { items?: Array<{ track?: PartnerEntity }> };
    albums?: { items?: Array<{ releases?: { items?: PartnerEntity[] } }> };
    singles?: { items?: Array<{ releases?: { items?: PartnerEntity[] } }> };
    compilations?: {
      items?: Array<{ releases?: { items?: PartnerEntity[] } }>;
    };
    /** Flat list of the albums behind the artist's most popular tracks. */
    popularReleasesAlbums?: { items?: PartnerEntity[] };
    latest?: PartnerEntity;
  };
}

interface PartnerWrapper {
  __typename?: string;
  data?: PartnerEntity;
  item?: PartnerWrapper;
}

interface PartnerSearchData {
  searchV2?: {
    query?: string;
    topResultsV2?: { itemsV2?: PartnerWrapper[]; items?: PartnerWrapper[] };
    artists?: { items?: PartnerWrapper[] };
    albumsV2?: { items?: PartnerWrapper[] };
    tracksV2?: { items?: PartnerWrapper[] };
  };
}

interface PartnerArtistData {
  artistUnion?: PartnerEntity;
}

/** Compact artist overview used by the Discover graph. */
export interface SpotifyDiscoverArtist {
  artist: SpotifyArtistSummary | null;
  topTracks: SpotifyCatalogTrack[];
  related: SpotifyArtistSummary[];
}

/** One track inside a native Spotify radio/mix playlist. */
export interface SpotifyRadioTrack {
  id: string;
  title: string;
  artist: string;
  artists: string[];
  durationMs: number;
  releaseDate: string | null;
  /** Filled by on-demand playlist resolution; absent on generation rows. */
  album?: string;
  albumId?: string | null;
  coverUrl?: string | null;
  /** Zero-based position in the mix, used as a tie-breaker. */
  position: number;
}

/** Native Spotify "inspired by" radio playlist for a track or artist seed. */
export interface SpotifyRadioMix {
  playlistId: string;
  name: string;
  description: string;
  coverUrl: string | null;
  tracks: SpotifyRadioTrack[];
}

/** One card from the signed-in web player's "Made For You" shelf. */
export interface SpotifyMadeForYouMix {
  playlistId: string;
  name: string;
  description: string;
  coverUrl: string | null;
  /** daily-mix, discover-weekly or release-radar. */
  format: string;
  trackCount: number;
}

interface PartnerHomeFeed {
  home?: {
    sectionContainer?: {
      sections?: {
        items?: Array<{
          sectionItems?: {
            items?: Array<{
              content?: {
                data?: {
                  __typename?: string;
                  uri?: string;
                  name?: string;
                  description?: string;
                  format?: string;
                  images?: {
                    items?: Array<{ sources?: ImageSource[] }>;
                  };
                  content?: { totalCount?: number };
                };
              };
            }>;
          };
        }>;
      };
    };
  };
}

interface EmbedEntity {
  id?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  artists?: Array<{ name?: string }>;
  releaseDate?: { isoString?: string };
  duration?: number;
  coverArt?: { sources?: ImageSource[] };
  visualIdentity?: {
    image?: Array<{ url?: string; maxHeight?: number; maxWidth?: number }>;
  };
  trackList?: Array<{
    uri?: string;
    title?: string;
    subtitle?: string;
    duration?: number;
  }>;
}

interface EmbedNextData {
  props?: {
    pageProps?: {
      state?: {
        data?: {
          entity?: EmbedEntity;
        };
      };
    };
  };
}

interface PartnerAlbumData {
  albumUnion?: PartnerEntity;
}

interface Credentials {
  spDc: string;
  spKey: string;
}

interface Cached<T> {
  at: number;
  value: T;
}

/** Partner play counts arrive as a number, but older responses used strings. */
function playcountValue(
  value: number | string | null | undefined,
): number | null {
  const count = typeof value === "number" ? value : Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.trunc(count) : null;
}

function pickImage(images: ImageSource[] | undefined): string | null {
  if (!images || images.length === 0) return null;
  const sorted = [...images].sort(
    (a, b) =>
      (b.width ?? 0) * (b.height ?? 0) -
      (a.width ?? 0) * (a.height ?? 0),
  );
  return sorted.find((image) => image.url)?.url ?? null;
}

function idFromUri(uri: string | undefined, kind: string): string | null {
  if (!uri) return null;
  const match = new RegExp(`^spotify:${kind}:([A-Za-z0-9]+)$`).exec(uri);
  return match?.[1] ?? null;
}

function normalizeWebArtist(artist: WebArtist): SpotifyArtistSummary | null {
  const id = artist.id?.trim();
  const name = artist.name?.trim();
  if (!id || !name) return null;
  return {
    id,
    name,
    imageUrl: pickImage(artist.images),
    genres: Array.isArray(artist.genres) ? artist.genres : [],
    followers: artist.followers?.total ?? 0,
    monthlyListeners: 0,
    popularity: artist.popularity ?? 0,
    spotifyUrl: `https://open.spotify.com/artist/${id}`,
  };
}

function normalizeWebAlbum(album: WebAlbum): SpotifyAlbumSummary | null {
  const id = album.id?.trim();
  const title = album.name?.trim();
  if (!id || !title) return null;
  const artists = (album.artists ?? [])
    .map((artist) => artist.name?.trim())
    .filter((name): name is string => Boolean(name));
  const precision =
    album.release_date_precision === "year" ||
    album.release_date_precision === "month"
      ? album.release_date_precision
      : "day";
  return {
    id,
    title,
    artist: artists.join(", "),
    artists,
    releaseDate: album.release_date ?? "",
    releaseDatePrecision: precision,
    coverUrl: pickImage(album.images),
    spotifyUrl: `https://open.spotify.com/album/${id}`,
    totalTracks: album.total_tracks ?? 0,
    type: (album.album_type ?? "album").toUpperCase(),
  };
}

function normalizeWebTrack(
  track: WebTrack,
  fallbackAlbum?: { id?: string; name?: string; coverUrl?: string | null },
): SpotifyCatalogTrack | null {
  const id = track.id?.trim();
  const title = track.name?.trim();
  if (!id || !title) return null;
  const artists = (track.artists ?? [])
    .map((artist) => artist.name?.trim())
    .filter((name): name is string => Boolean(name));
  const albumId = track.album?.id?.trim() ?? fallbackAlbum?.id ?? null;
  return {
    id,
    title,
    artist: artists.join(", "),
    artists,
    album: track.album?.name?.trim() ?? fallbackAlbum?.name ?? "",
    albumId,
    coverUrl:
      pickImage(track.album?.images) ?? fallbackAlbum?.coverUrl ?? null,
    durationMs: track.duration_ms ?? 0,
    trackNumber: track.track_number ?? 0,
    spotifyUrl: `https://open.spotify.com/track/${id}`,
    playcount: playcountValue(track.playcount),
  };
}

function normalizePartnerArtists(
  entity: PartnerEntity | undefined,
): string[] {
  return (entity?.artists?.items ?? [])
    .map((artist) => artist.profile?.name?.trim())
    .filter((name): name is string => Boolean(name));
}

function normalizePartnerArtist(
  entity: PartnerEntity | undefined,
): SpotifyArtistSummary | null {
  const id = idFromUri(entity?.uri, "artist") ?? entity?.id?.trim() ?? null;
  const name = entity?.profile?.name?.trim() ?? entity?.name?.trim();
  if (!id || !name) return null;
  const genres =
    entity?.profile?.genres?.items ?? entity?.genres?.items ?? [];
  return {
    id,
    name,
    imageUrl: pickImage(entity?.visuals?.avatarImage?.sources),
    genres: genres
      .map((genre) => genre.name?.trim())
      .filter((genre): genre is string => Boolean(genre)),
    followers: entity?.stats?.followers ?? 0,
    monthlyListeners: entity?.stats?.monthlyListeners ?? 0,
    popularity: entity?.stats?.monthlyListeners ?? 0,
    spotifyUrl: `https://open.spotify.com/artist/${id}`,
  };
}

function normalizePartnerAlbum(
  entity: PartnerEntity | undefined,
): SpotifyAlbumSummary | null {
  const id = idFromUri(entity?.uri, "album") ?? entity?.id?.trim() ?? null;
  const title = entity?.name?.trim();
  if (!id || !title) return null;
  const artists = normalizePartnerArtists(entity);
  const iso = entity?.date?.isoString ?? "";
  const precision =
    entity?.date?.precision === "YEAR"
      ? "year"
      : entity?.date?.precision === "MONTH"
        ? "month"
        : "day";
  return {
    id,
    title,
    artist: artists.join(", "),
    artists,
    releaseDate: iso || (entity?.date?.year ? String(entity.date.year) : ""),
    releaseDatePrecision: precision,
    coverUrl: pickImage(entity?.coverArt?.sources),
    spotifyUrl: `https://open.spotify.com/album/${id}`,
    totalTracks:
      entity?.tracksV2?.totalCount ?? entity?.tracks?.totalCount ?? 0,
    type: (entity?.type ?? "ALBUM").toUpperCase(),
  };
}

function webReleaseToAlbum(
  release: SpotifyWebRelease,
  fallbackArtist: string,
): SpotifyAlbumSummary {
  const artist = fallbackArtist.trim();
  return {
    id: release.id,
    title: release.title,
    artist,
    artists: artist ? [artist] : [],
    releaseDate: release.releaseDate,
    releaseDatePrecision: release.releaseDatePrecision,
    coverUrl: release.coverUrl,
    spotifyUrl: release.spotifyUrl,
    totalTracks: release.totalTracks,
    type: release.type.toUpperCase(),
  };
}

function normalizePartnerTrack(
  entity: PartnerEntity | undefined,
): SpotifyCatalogTrack | null {
  const id = idFromUri(entity?.uri, "track");
  const title = entity?.name?.trim();
  if (!id || !title) return null;
  const artists = normalizePartnerArtists(entity);
  const albumId = idFromUri(entity?.albumOfTrack?.uri, "album");
  return {
    id,
    title,
    artist: artists.join(", "),
    artists,
    album: entity?.albumOfTrack?.name?.trim() ?? "",
    albumId,
    coverUrl: pickImage(entity?.albumOfTrack?.coverArt?.sources),
    durationMs: entity?.duration?.totalMilliseconds ?? 0,
    trackNumber: entity?.trackNumber ?? 0,
    spotifyUrl: `https://open.spotify.com/track/${id}`,
    playcount: playcountValue(entity?.playcount),
    releaseDate: partnerDate(entity?.albumOfTrack?.date),
  };
}

function partnerDate(
  date:
    | { isoString?: string; precision?: string; year?: number }
    | undefined,
): string | null {
  if (!date) return null;
  const iso = date.isoString?.trim();
  if (iso) return iso.slice(0, 10);
  return date.year ? String(date.year) : null;
}

function unwrapPartnerEntity(wrapper: PartnerWrapper | undefined): PartnerEntity | undefined {
  if (!wrapper) return undefined;
  if (wrapper.data) return wrapper.data;
  if (wrapper.item) return unwrapPartnerEntity(wrapper.item);
  return wrapper as PartnerEntity;
}

function releaseArray(
  groups: Array<{ releases?: { items?: PartnerEntity[] } }> | undefined,
): SpotifyAlbumSummary[] {
  const albums: SpotifyAlbumSummary[] = [];
  for (const group of groups ?? []) {
    for (const release of group.releases?.items ?? []) {
      const album = normalizePartnerAlbum(release);
      if (album) albums.push(album);
    }
  }
  return albums;
}

function yearOf(value: string): number {
  const year = Number.parseInt(value.slice(0, 4), 10);
  return Number.isFinite(year) ? year : 0;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Web-player tokens are routinely rate limited by the public Web API (429).
 * Reads fall back to Spotify's partner GraphQL, so a rate-limit warning from
 * the REST attempt is noise once the fallback returned data.
 */
function isRateLimitWarning(warning: string): boolean {
  return (
    /^Spotify Web API 429/.test(warning) ||
    /API rate limit exceeded/i.test(warning)
  );
}

function visibleWarnings(warnings: string[]): string[] {
  return [...new Set(warnings)].filter(
    (warning) => !isRateLimitWarning(warning),
  );
}

async function fetchJson<T>(url: string, init: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `Spotify Web API ${response.status}${text ? `: ${text.slice(0, 160)}` : ""}`,
      );
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

async function fetchText(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": BROWSER_USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}


export interface ParsedSpotifyLink {
  kind: SpotifyLinkKind;
  id: string;
  url: string;
}

const SPOTIFY_LINK_KINDS: readonly SpotifyLinkKind[] = [
  "track",
  "album",
  "artist",
  "playlist",
];
const SPOTIFY_LINK_HOSTS = new Set([
  "open.spotify.com",
  "play.spotify.com",
  "www.open.spotify.com",
  "spotify.com",
  "www.spotify.com",
]);
const SPOTIFY_SHORT_LINK_HOSTS = new Set([
  "spotify.link",
  "www.spotify.link",
  "spotify.app.link",
  "spoti.fi",
]);
const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_SHORT_URL_PATTERN =
  /^https?:\/\/(?:[\w-]+\.)?(?:spotify\.link|spoti\.fi|spotify\.app\.link)\/\S*$/i;

function isSpotifyLinkKind(value: string): value is SpotifyLinkKind {
  return (SPOTIFY_LINK_KINDS as readonly string[]).includes(value);
}

function normalizedUrlInput(raw: string): string {
  const input = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return input;
  if (
    /^(?:(?:open|play|www)\.spotify\.com|spotify\.com|spotify\.link|spoti\.fi|spotify\.app\.link)\//i.test(
      input,
    )
  ) {
    return `https://${input}`;
  }
  return input;
}

/**
 * Parse a full Spotify URL or spotify: URI. Short share links (spotify.link)
 * are not expanded here; `expandSpotifyShortLink` resolves those first.
 */
export function parseSpotifyLink(raw: string): ParsedSpotifyLink | null {
  const input = raw.trim();
  if (!input) return null;

  const uri = /^spotify:(track|album|artist|playlist):([A-Za-z0-9]{22})$/i.exec(
    input,
  );
  if (uri) {
    const kind = uri[1].toLowerCase() as SpotifyLinkKind;
    const id = uri[2];
    return { kind, id, url: `https://open.spotify.com/${kind}/${id}` };
  }
  const legacyPlaylist =
    /^spotify:user:[^:]+:playlist:([A-Za-z0-9]{22})$/i.exec(input);
  if (legacyPlaylist) {
    const id = legacyPlaylist[1];
    return { kind: "playlist", id, url: `https://open.spotify.com/playlist/${id}` };
  }

  const candidate = normalizedUrlInput(input);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(candidate);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return null;
  }
  if (!SPOTIFY_LINK_HOSTS.has(parsedUrl.hostname.toLowerCase())) return null;

  const segments = parsedUrl.pathname.split("/").filter(Boolean);
  if (segments[0]?.toLowerCase().startsWith("intl-")) segments.shift();
  if (segments[0]?.toLowerCase() === "embed") segments.shift();
  const kindRaw = segments[0]?.toLowerCase() ?? "";
  if (!isSpotifyLinkKind(kindRaw)) return null;
  const id = segments[1] ?? "";
  if (!SPOTIFY_ID_PATTERN.test(id)) return null;
  return {
    kind: kindRaw,
    id,
    url: `https://open.spotify.com/${kindRaw}/${id}`,
  };
}

export function isSpotifyLinkInput(raw: string): boolean {
  const input = raw.trim();
  return Boolean(parseSpotifyLink(input)) || SPOTIFY_SHORT_URL_PATTERN.test(input);
}

async function expandSpotifyShortLink(raw: string): Promise<string | null> {
  const input = normalizedUrlInput(raw);
  let host: string;
  try {
    host = new URL(input).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!SPOTIFY_SHORT_LINK_HOSTS.has(host)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(input, {
      redirect: "follow",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": BROWSER_USER_AGENT,
      },
      signal: controller.signal,
    });
    const finalUrl = response.url;
    if (parseSpotifyLink(finalUrl)) return finalUrl;
    const html = await response.text().catch(() => "");
    const match =
      /https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:track|album|artist|playlist)\/[A-Za-z0-9]{22}/i.exec(
        html,
      );
    return match?.[0] ?? finalUrl ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function linkInfo(
  parsed: ParsedSpotifyLink,
  title: string,
  subtitle: string,
  coverUrl: string | null,
): SpotifyLinkInfo {
  return {
    kind: parsed.kind,
    id: parsed.id,
    url: parsed.url,
    title,
    subtitle,
    coverUrl,
  };
}

function parseEmbedNextData(html: string): EmbedNextData | null {
  const match =
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    );
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]) as EmbedNextData;
  } catch {
    return null;
  }
}

function splitCreditNames(value: string): string[] {
  return value
    .replace(/\s+\b(?:feat(?:uring)?|ft|with)\.?\s+/gi, ", ")
    .split(/\s*(?:,|&|\/|\s+x\s+)\s*/i)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function pickEmbedCover(entity: EmbedEntity | undefined): string | null {
  const images = entity?.visualIdentity?.image ?? [];
  const sorted = [...images].sort(
    (a, b) =>
      (b.maxWidth ?? 0) * (b.maxHeight ?? 0) -
      (a.maxWidth ?? 0) * (a.maxHeight ?? 0),
  );
  return sorted.find((image) => image.url)?.url ?? null;
}

/**
 * Spotify catalog bridge for global search and the hybrid artist page.
 *
 * The public Web API is the primary source required by the feature spec. Web
 * player tokens are frequently rate limited, so every read also has a
 * first-party partner GraphQL fallback and short in-memory cache.
 */
export class SpotifyCatalogService {
  private partnerClient: SpotifyWebClient | null = null;
  private partnerKey = "";
  private readonly cache = new Map<string, Cached<unknown>>();
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly deps: SpotifyWebDeps,
    private readonly store: LibraryStore,
    private readonly artistCache?: ArtistCacheStore,
  ) {}

  private rememberArtists(artists: Array<SpotifyArtistSummary | null>): void {
    for (const artist of artists) {
      this.artistCache?.remember(artist);
    }
  }

  private cached<T>(key: string): T | null {
    const entry = this.cache.get(key) as Cached<T> | undefined;
    if (!entry) return null;
    if (Date.now() - entry.at > CACHE_MS) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  private remember<T>(key: string, value: T): T {
    // Refresh insertion order so the first entry has the earliest expiry.
    this.cache.delete(key);
    this.cache.set(key, { at: Date.now(), value });
    if (!this.expiryTimer) this.scheduleExpiry();
    return value;
  }

  private scheduleExpiry(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      const remaining = entry.at + CACHE_MS + 1 - now;
      if (remaining > 0) {
        this.expiryTimer = setTimeout(() => {
          this.expiryTimer = null;
          this.scheduleExpiry();
        }, remaining);
        this.expiryTimer.unref();
        return;
      }
      this.cache.delete(key);
    }
  }

  private async credentials(): Promise<Credentials> {
    const cookies = await readSpotifyCookies(this.deps.session.defaultSession);
    const spDc =
      cookies.spDc || this.store.getSetting("spotify_sp_dc")?.trim() || "";
    const spKey =
      cookies.spKey || this.store.getSetting("spotify_sp_key")?.trim() || "";
    if (!spDc || !spKey) {
      throw new Error(
        "Spotify is not connected. Open Settings → Providers and sign in first.",
      );
    }
    return { spDc, spKey };
  }

  private async web<T>(path: string): Promise<T> {
    const credentials = await this.credentials();
    const token = await getSpotifyAccessToken(
      this.deps,
      credentials.spDc,
      credentials.spKey,
    );
    if (!token.token) {
      throw new Error(token.message || "Spotify access token is unavailable.");
    }
    return fetchJson<T>(`${WEB_API}${path}`, {
      headers: {
        Authorization: `Bearer ${token.token}`,
        Accept: "application/json",
      },
    });
  }

  private async partner(): Promise<SpotifyWebClient> {
    const credentials = await this.credentials();
    const key = `${credentials.spDc}\u0000${credentials.spKey}`;
    if (!this.partnerClient || this.partnerKey !== key) {
      this.partnerClient?.dispose();
      this.partnerClient = new SpotifyWebClient(this.deps);
      this.partnerKey = key;
    }
    await this.partnerClient.configure(credentials.spDc, credentials.spKey);
    return this.partnerClient;
  }

  /**
   * Album titles for tracks whose album is not part of the artist's own
   * discography (features and collaborations). The overview response exposes
   * only the album URI, so resolve the few missing titles in small batches.
   */
  private async albumNames(
    client: SpotifyWebClient,
    albumIds: string[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const pending: string[] = [];
    for (const id of new Set(albumIds)) {
      if (!id) continue;
      const cached = this.cached<string>(`album-name:${id}`);
      if (cached) names.set(id, cached);
      else pending.push(id);
    }

    const batchSize = 4;
    for (let index = 0; index < pending.length; index += batchSize) {
      const batch = pending.slice(index, index + batchSize);
      const results = await Promise.allSettled(
        batch.map(async (id) => {
          const data = await client.graphql<PartnerAlbumData>(
            "getAlbum",
            {
              uri: `spotify:album:${id}`,
              locale: "",
              offset: 0,
              limit: 1,
            },
            ALBUM_HASH,
          );
          return { id, title: data.albumUnion?.name?.trim() ?? "" };
        }),
      );
      for (const result of results) {
        if (result.status !== "fulfilled" || !result.value.title) continue;
        names.set(result.value.id, result.value.title);
        this.remember(`album-name:${result.value.id}`, result.value.title);
      }
    }
    return names;
  }

  private async searchPartner(
    term: string,
    warnings: string[],
  ): Promise<SpotifySearchCatalog | null> {
    const client = await this.partner();

    const collect = (data: PartnerSearchData) => {
      const artists: SpotifyArtistSummary[] = [];
      const albums: SpotifyAlbumSummary[] = [];
      const tracks: SpotifyCatalogTrack[] = [];
      const albumUris: string[] = [];

      const add = (entity: PartnerEntity | undefined) => {
        if (!entity) return;
        const type = entity.__typename;
        if (type === "Artist") {
          const artist = normalizePartnerArtist(entity);
          if (artist && !artists.some((item) => item.id === artist.id)) {
            artists.push(artist);
          }
          return;
        }
        if (type === "Album") {
          const album = normalizePartnerAlbum(entity);
          if (album && !albums.some((item) => item.id === album.id)) {
            albums.push(album);
          }
          return;
        }
        if (type === "Track") {
          const track = normalizePartnerTrack(entity);
          if (track && !tracks.some((item) => item.id === track.id)) {
            tracks.push(track);
          }
        }
      };

      const search = data.searchV2;
      const top = search?.topResultsV2?.itemsV2 ?? [];
      for (const wrapper of top) add(unwrapPartnerEntity(wrapper));
      for (const wrapper of search?.artists?.items ?? []) {
        add(unwrapPartnerEntity(wrapper));
      }
      for (const wrapper of search?.albumsV2?.items ?? []) {
        const entity = unwrapPartnerEntity(wrapper);
        add(entity);
        if (entity?.uri && !entity.name) albumUris.push(entity.uri);
      }
      for (const wrapper of search?.tracksV2?.items ?? []) {
        add(unwrapPartnerEntity(wrapper));
      }

      return { artists, albums, tracks, albumUris };
    };

    const finish = (
      values: ReturnType<typeof collect>,
    ): SpotifySearchCatalog | null => {
      const { artists, albums, tracks } = values;
      if (artists.length === 0 && albums.length === 0 && tracks.length === 0) {
        return null;
      }
      return {
        query: term,
        artists: artists.slice(0, 12),
        albums: albums.slice(0, 12),
        tracks: tracks.slice(0, 12),
        warnings,
      };
    };

    type Collected = ReturnType<typeof collect>;
    const merge = (target: Collected, source: Collected) => {
      for (const artist of source.artists) {
        if (!target.artists.some((item) => item.id === artist.id)) {
          target.artists.push(artist);
        }
      }
      for (const album of source.albums) {
        if (!target.albums.some((item) => item.id === album.id)) {
          target.albums.push(album);
        }
      }
      for (const track of source.tracks) {
        if (!target.tracks.some((item) => item.id === track.id)) {
          target.tracks.push(track);
        }
      }
      target.albumUris.push(...source.albumUris);
    };

    const [topResult, assistedResult] = await Promise.allSettled([
      client.graphql<PartnerSearchData>(
        "searchTopResultsList",
        {
          query: term,
          limit: 24,
          offset: 0,
          numberOfTopResults: 24,
          includeArtistHasConcertsField: false,
          includeAudiobooks: false,
          includeAuthors: false,
          includePreReleases: false,
          includeAlbumPreReleases: false,
          includeEpisodeContentRatingsV2: false,
          isPrefix: null,
          sectionFilters: ["GENERIC"],
        },
        SEARCH_HASH,
      ),
      client.graphql<PartnerSearchData>(
        "assistedCurationSearch",
        { term, limit: 24, numberOfTopResults: 24 },
        ASSISTED_SEARCH_HASH,
      ),
    ]);

    const values: Collected = {
      artists: [],
      albums: [],
      tracks: [],
      albumUris: [],
    };
    if (topResult.status === "fulfilled") {
      merge(values, collect(topResult.value));
    }
    if (assistedResult.status === "fulfilled") {
      const assisted = collect(assistedResult.value);
      merge(values, assisted);
      // The assisted query returns only URIs for its sections. Resolve a few
      // albums so the search page can show real download cards.
      const knownAlbums = new Set(values.albums.map((album) => album.id));
      const pendingAlbums = assisted.albumUris
        .map((uri) => /^spotify:album:([A-Za-z0-9]+)$/.exec(uri)?.[1])
        .filter(
          (id): id is string => Boolean(id) && !knownAlbums.has(id as string),
        )
        .slice(0, 8);
      if (pendingAlbums.length > 0) {
        const resolved = await Promise.allSettled(
          pendingAlbums.map((id) =>
            client.graphql<PartnerAlbumData>(
              "getAlbum",
              {
                uri: `spotify:album:${id}`,
                locale: "",
                offset: 0,
                limit: 50,
              },
              ALBUM_HASH,
            ),
          ),
        );
        for (const entry of resolved) {
          if (entry.status !== "fulfilled") continue;
          const album = normalizePartnerAlbum(entry.value.albumUnion);
          if (album && !knownAlbums.has(album.id)) {
            knownAlbums.add(album.id);
            values.albums.push(album);
          }
        }
      }
    }

    if (
      topResult.status === "rejected" &&
      assistedResult.status === "rejected"
    ) {
      warnings.push(
        `Spotify GraphQL search failed: ${errorMessage(
          topResult.reason ?? assistedResult.reason,
        )}`,
      );
    }

    if (values.artists.length === 0 && values.tracks.length === 0) {
      // Older partner responses only expose the dedicated artist section.
      try {
        const fallbackArtists = await client.searchArtists(term, 12);
        for (const artist of fallbackArtists) {
          values.artists.push({
            ...artist,
            genres: [],
            followers: 0,
            monthlyListeners: 0,
            popularity: 0,
            spotifyUrl: `https://open.spotify.com/artist/${artist.id}`,
          });
        }
      } catch {
        // Search has already reported a failure when both queries failed.
      }
    }

    return finish(values);
  }

  /**
   * Resolve a pasted Spotify URL/URI into the same catalog shape as search,
   * so the Spotify search view can display the linked track, artist, album or
   * playlist immediately.
   */
  async resolveLink(rawInput: string): Promise<SpotifySearchCatalog> {
    const input = rawInput.trim();
    if (!input) throw new Error("Paste a Spotify link.");

    let parsed = parseSpotifyLink(input);
    if (!parsed && isSpotifyLinkInput(input)) {
      const expanded = await expandSpotifyShortLink(input);
      if (expanded) parsed = parseSpotifyLink(expanded);
    }
    if (!parsed) {
      throw new Error(
        "Paste a valid Spotify track, album, artist or playlist link.",
      );
    }

    const cacheKey = `link:${parsed.kind}:${parsed.id}`;
    const cached = this.cached<SpotifySearchCatalog>(cacheKey);
    if (cached) return cached;

    if (parsed.kind === "track") {
      let track: SpotifyCatalogTrack | null = null;
      const errors: string[] = [];
      try {
        const data = await this.web<WebTrack>(`/tracks/${parsed.id}`);
        track = normalizeWebTrack(data);
      } catch (error) {
        errors.push(errorMessage(error));
      }
      if (!track) {
        try {
          track = await this.trackMetadata(parsed.id);
        } catch (error) {
          errors.push(errorMessage(error));
        }
      }
      if (!track) {
        throw new Error(
          errors.join(" ") || "Spotify did not return this track.",
        );
      }
      const catalog: SpotifySearchCatalog = {
        query: parsed.url,
        artists: [],
        albums: [],
        tracks: [track],
        warnings: [],
        link: linkInfo(parsed, track.title, track.artist, track.coverUrl),
      };
      return this.remember(cacheKey, catalog);
    }

    if (parsed.kind === "album") {
      const result = await this.album(parsed.id);
      const catalog: SpotifySearchCatalog = {
        query: parsed.url,
        artists: [],
        albums: [result.album],
        tracks: result.tracks,
        warnings: result.warnings,
        link: linkInfo(
          parsed,
          result.album.title,
          result.album.artist || "Album",
          result.album.coverUrl,
        ),
      };
      return this.remember(cacheKey, catalog);
    }

    if (parsed.kind === "artist") {
      const result = await this.artist(parsed.id);
      const catalog: SpotifySearchCatalog = {
        query: parsed.url,
        artists: [result.artist],
        albums: result.albums,
        tracks: result.topTracks,
        warnings: result.warnings,
        link: linkInfo(
          parsed,
          result.artist.name,
          "Artist",
          result.artist.imageUrl,
        ),
      };
      return this.remember(cacheKey, catalog);
    }

    const playlist = await this.fetchRadioPlaylist(parsed.id);
    if (!playlist) {
      throw new Error("Spotify did not return this playlist.");
    }
    const playlistLimit = 60;
    const ids = playlist.ids.slice(0, playlistLimit);
    const tracks: SpotifyRadioTrack[] = [];
    let index = 0;
    const workers = Array.from(
      { length: Math.min(8, ids.length) },
      async () => {
        while (index < ids.length) {
          const position = index;
          index += 1;
          const id = ids[position];
          if (!id) continue;
          try {
            const meta = await this.trackMetadata(id);
            if (!meta || !meta.title.trim() || !meta.artist.trim()) continue;
            tracks.push({
              id,
              title: meta.title,
              artist: meta.artist,
              artists: meta.artists,
              durationMs: meta.durationMs,
              releaseDate: meta.releaseDate ?? null,
              album: meta.album,
              albumId: meta.albumId,
              coverUrl: meta.coverUrl,
              position,
            });
          } catch {
            // One missing embed row must not sink the whole playlist.
          }
        }
      },
    );
    await Promise.all(workers);
    tracks.sort((a, b) => a.position - b.position);
    if (tracks.length === 0) {
      throw new Error("Spotify did not return tracks for this playlist.");
    }
    const catalogTracks: SpotifyCatalogTrack[] = tracks.map((track) => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      artists: track.artists,
      album: track.album ?? "",
      albumId: track.albumId ?? null,
      coverUrl: track.coverUrl ?? playlist.coverUrl,
      durationMs: track.durationMs,
      trackNumber: 0,
      spotifyUrl: `https://open.spotify.com/track/${track.id}`,
      playcount: null,
      releaseDate: track.releaseDate,
    }));
    const warnings =
      playlist.ids.length > playlistLimit
        ? [
            `Showing the first ${playlistLimit} of ${playlist.ids.length} tracks from this playlist.`,
          ]
        : [];
    const catalog: SpotifySearchCatalog = {
      query: parsed.url,
      artists: [],
      albums: [],
      tracks: catalogTracks,
      warnings,
      link: linkInfo(
        parsed,
        playlist.name || "Spotify playlist",
        `${playlist.ids.length} track${playlist.ids.length === 1 ? "" : "s"}`,
        playlist.coverUrl,
      ),
    };
    return this.remember(cacheKey, catalog);
  }

  async search(rawQuery: string): Promise<SpotifySearchCatalog> {
    const term = rawQuery.trim();
    if (!term) {
      return {
        query: "",
        artists: [],
        albums: [],
        tracks: [],
        warnings: [],
      };
    }
    const cacheKey = `search:${term.toLocaleLowerCase()}`;
    const cached = this.cached<SpotifySearchCatalog>(cacheKey);
    if (cached) return cached;

    const warnings: string[] = [];
    try {
      const data = await this.web<WebSavedSearch>(
        `/search?q=${encodeURIComponent(term)}&type=artist,album,track&limit=12`,
      );
      const result: SpotifySearchCatalog = {
        query: term,
        artists: (data.artists?.items ?? [])
          .map(normalizeWebArtist)
          .filter((artist): artist is SpotifyArtistSummary => Boolean(artist)),
        albums: (data.albums?.items ?? [])
          .map(normalizeWebAlbum)
          .filter((album): album is SpotifyAlbumSummary => Boolean(album)),
        tracks: (data.tracks?.items ?? [])
          .map((track) => normalizeWebTrack(track))
          .filter((track): track is SpotifyCatalogTrack => Boolean(track)),
        warnings,
      };
      this.rememberArtists(result.artists);
      return this.remember(cacheKey, result);
    } catch (error) {
      warnings.push(errorMessage(error));
    }

    const fallback = await this.searchPartner(term, warnings);
    if (fallback) {
      // The public API is frequently rate limited for web-player tokens. The
      // partner fallback is expected, so do not surface that transient error.
      const visible = visibleWarnings(fallback.warnings);
      this.rememberArtists(fallback.artists);
      return this.remember(cacheKey, { ...fallback, warnings: visible });
    }
    throw new Error(warnings.join(" ") || "Spotify search is unavailable.");
  }

  private partnerOverview(
    data: PartnerArtistData,
  ): {
    artist: SpotifyArtistSummary | null;
    topTracks: SpotifyCatalogTrack[];
    albums: SpotifyAlbumSummary[];
  } {
    const entity = data.artistUnion;
    const artist = normalizePartnerArtist(entity);
    const topTracks = (entity?.discography?.topTracks?.items ?? [])
      .map((item) => normalizePartnerTrack(item.track))
      .filter((track): track is SpotifyCatalogTrack => Boolean(track));
    const popularReleases = (
      entity?.discography?.popularReleasesAlbums?.items ?? []
    )
      .map((album) => normalizePartnerAlbum(album))
      .filter((album): album is SpotifyAlbumSummary => Boolean(album));
    const latest = normalizePartnerAlbum(entity?.discography?.latest);
    const albums = [
      ...releaseArray(entity?.discography?.albums?.items),
      ...releaseArray(entity?.discography?.singles?.items),
      ...releaseArray(entity?.discography?.compilations?.items),
      ...popularReleases,
      ...(latest ? [latest] : []),
    ];
    const unique = new Map<string, SpotifyAlbumSummary>();
    // The overview's top-track payload only carries an album URI. Fill the
    // title from the releases embedded in the same response, which include
    // popularReleasesAlbums for collaborations missing from the discography.
    const albumNameById = new Map<string, string>();
    for (const album of albums) {
      unique.set(album.id, album);
      albumNameById.set(album.id, album.title);
    }
    for (const track of topTracks) {
      if (track.album || !track.albumId) continue;
      track.album = albumNameById.get(track.albumId) ?? "";
    }
    return {
      artist,
      topTracks,
      albums: [...unique.values()].sort(
        (a, b) => yearOf(b.releaseDate) - yearOf(a.releaseDate),
      ),
    };
  }

  /**
   * Lightweight artist read for the recommendation graph. Unlike `artist()`,
   * it asks only the first-party overview query and returns the related-artist
   * rail plus popular tracks in one response. Calls are made by the Discover
   * service through the shared SpotifyWebClient, one at a time.
   */
  async discoverArtist(rawArtistId: string): Promise<SpotifyDiscoverArtist> {
    const artistId = rawArtistId.trim();
    if (!artistId) throw new Error("An artist id is required.");
    const cacheKey = `discover-artist:${artistId}`;
    const cached = this.cached<SpotifyDiscoverArtist>(cacheKey);
    if (cached) return cached;

    const client = await this.partner();
    const data = await client.graphql<PartnerArtistData>(
      "queryArtistOverview",
      {
        uri: `spotify:artist:${artistId}`,
        locale: "",
        preReleaseV2: false,
      },
      ARTIST_OVERVIEW_HASH,
    );
    const entity = data.artistUnion;
    const artist = normalizePartnerArtist(entity);
    const topTracks = (entity?.discography?.topTracks?.items ?? [])
      .map((item) => normalizePartnerTrack(item.track))
      .filter((track): track is SpotifyCatalogTrack => Boolean(track));

    const albums = [
      ...releaseArray(entity?.discography?.albums?.items),
      ...releaseArray(entity?.discography?.singles?.items),
      ...releaseArray(entity?.discography?.compilations?.items),
      ...(entity?.discography?.popularReleasesAlbums?.items ?? [])
        .map((album) => normalizePartnerAlbum(album))
        .filter((album): album is SpotifyAlbumSummary => Boolean(album)),
    ];
    const releaseDates = new Map<string, string>();
    for (const album of albums) {
      if (album.releaseDate) releaseDates.set(album.id, album.releaseDate);
    }
    for (const track of topTracks) {
      if (track.releaseDate || !track.albumId) continue;
      const releaseDate = releaseDates.get(track.albumId);
      if (releaseDate) track.releaseDate = releaseDate;
    }

    const related = (entity?.relatedContent?.relatedArtists?.items ?? [])
      .map((relatedArtist) => normalizePartnerArtist(relatedArtist))
      .filter(
        (relatedArtist): relatedArtist is SpotifyArtistSummary =>
          Boolean(relatedArtist),
      );

    if (artist) this.artistCache?.remember(artist);
    for (const relatedArtist of related) {
      this.artistCache?.remember(relatedArtist);
    }

    return this.remember(cacheKey, { artist, topTracks, related });
  }

  /**
   * Resolve a track or artist seed to Spotify's native "inspired by" radio
   * playlist. The web player's spclient session returns the playlist id, then
   * the playlist endpoint returns its track order. The public embed page adds
   * titles, artists and durations without hitting the Web API rate limit.
   */
  async radioForSeed(rawSeedUri: string): Promise<SpotifyRadioMix | null> {
    const seedUri = rawSeedUri.trim();
    if (!seedUri.startsWith("spotify:")) {
      throw new Error("A Spotify track or artist URI is required.");
    }
    const cacheKey = `radio:${seedUri}`;
    const cached = this.cached<SpotifyRadioMix>(cacheKey);
    if (cached) return cached;

    const client = await this.partner();
    const inspired = await client.spclient<{
      mediaItems?: Array<{ uri?: string }>;
    }>(
      `https://spclient.wg.spotify.com/inspiredby-mix/v2/seed_to_playlist/${seedUri}?response-format=json`,
    );
    const playlistUri = inspired.mediaItems?.find((item) =>
      item.uri?.startsWith("spotify:playlist:"),
    )?.uri;
    const playlistId = playlistUri?.split(":").pop()?.trim();
    if (!playlistId) return null;

    const playlist = await this.fetchRadioPlaylist(playlistId);
    if (!playlist) return null;

    // The playlist embed is a different personalized variant, so it only
    // fills metadata for the subset of ids it happens to share. The on-demand
    // `radioPlaylist` method resolves every row from its own track embed.
    const embed = await this.radioEmbed(playlistId);
    const knownById = new Map(embed.tracks.map((track) => [track.id, track]));
    const tracks: SpotifyRadioTrack[] = playlist.ids.map((id, position) => {
      const known = knownById.get(id);
      return {
        id,
        title: known?.title ?? "",
        artist: known?.artist ?? "",
        artists: known?.artists ?? [],
        durationMs: known?.durationMs ?? 0,
        releaseDate: known?.releaseDate ?? null,
        position,
      };
    });

    const mix: SpotifyRadioMix = {
      playlistId,
      name: playlist.name || embed.name || "Spotify Radio",
      description: playlist.description,
      coverUrl: playlist.coverUrl ?? embed.coverUrl,
      tracks,
    };
    return this.remember(cacheKey, mix);
  }

  /**
   * Resolve a saved radio playlist on demand. Playlist cards only store the
   * summary, so the first play fetches each track's public embed metadata;
   * later plays reuse both the per-track and per-mix caches.
   */
  async radioPlaylist(rawPlaylistId: string): Promise<SpotifyRadioMix | null> {
    const playlistId = rawPlaylistId.trim();
    if (!playlistId) return null;
    const cacheKey = `radio-playlist:${playlistId}`;
    const cached = this.cached<SpotifyRadioMix>(cacheKey);
    if (cached) return cached;

    const playlist = await this.fetchRadioPlaylist(playlistId);
    if (!playlist) return null;

    const tracks: SpotifyRadioTrack[] = [];
    let index = 0;
    const workers = Array.from(
      { length: Math.min(8, playlist.ids.length) },
      async () => {
        while (index < playlist.ids.length) {
          const position = index;
          index += 1;
          const id = playlist.ids[position];
          if (!id) continue;
          try {
            const meta = await this.trackMetadata(id);
            if (!meta || !meta.title.trim() || !meta.artist.trim()) continue;
            tracks.push({
              id,
              title: meta.title,
              artist: meta.artist,
              artists: meta.artists,
              durationMs: meta.durationMs,
              releaseDate: meta.releaseDate ?? null,
              album: meta.album,
              albumId: meta.albumId,
              coverUrl: meta.coverUrl,
              position,
            });
          } catch {
            // One missing embed row must not sink the whole mix.
          }
        }
      },
    );
    await Promise.all(workers);
    tracks.sort((a, b) => a.position - b.position);

    const mix: SpotifyRadioMix = {
      playlistId,
      name: playlist.name || "Spotify Radio",
      description: playlist.description,
      coverUrl: playlist.coverUrl,
      tracks,
    };
    return this.remember(cacheKey, mix);
  }

  /**
   * The signed-in account's "Made For You" shelf: Daily Mix 1–6, Discover
   * Weekly and Release Radar. Only summaries are cached; tracks resolve on
   * demand through `radioPlaylist`.
   */
  async madeForYou(): Promise<SpotifyMadeForYouMix[]> {
    const cacheKey = "made-for-you";
    const cached = this.cached<SpotifyMadeForYouMix[]>(cacheKey);
    if (cached) return cached;

    const client = await this.partner();
    const data = await client.homeFeed<PartnerHomeFeed>();
    const formats = new Set([
      "daily-mix",
      "discover-weekly",
      "release-radar",
    ]);
    const mixes: SpotifyMadeForYouMix[] = [];
    const seen = new Set<string>();
    for (const section of data.home?.sectionContainer?.sections?.items ?? []) {
      for (const item of section.sectionItems?.items ?? []) {
        const playlist = item.content?.data;
        if (playlist?.__typename !== "Playlist") continue;
        const format = playlist.format?.trim() ?? "";
        if (!formats.has(format)) continue;
        const playlistId = idFromUri(playlist.uri, "playlist");
        const name = playlist.name?.trim() ?? "";
        if (!playlistId || !name || seen.has(playlistId)) continue;
        seen.add(playlistId);
        mixes.push({
          playlistId,
          name,
          description: playlist.description?.trim() ?? "",
          coverUrl: pickImage(playlist.images?.items?.[0]?.sources),
          format,
          trackCount: playlist.content?.totalCount ?? 0,
        });
      }
    }
    return this.remember(cacheKey, mixes);
  }

  private async fetchRadioPlaylist(playlistId: string): Promise<{
    ids: string[];
    name: string;
    description: string;
    coverUrl: string | null;
  } | null> {
    const client = await this.partner();
    const playlist = await client.spclient<{
      attributes?: {
        name?: string;
        description?: string;
        pictureSize?: Array<{ targetName?: string; url?: string }>;
      };
      contents?: { items?: Array<{ uri?: string }> };
    }>(
      `https://spclient.wg.spotify.com/playlist/v2/playlist/${playlistId}?market=from_token`,
    );

    const ids = (playlist.contents?.items ?? [])
      .map((item) => /^spotify:track:([A-Za-z0-9]+)$/.exec(item.uri ?? "")?.[1])
      .filter((id): id is string => Boolean(id));

    return {
      ids,
      name: playlist.attributes?.name?.trim() ?? "",
      description: playlist.attributes?.description?.trim() ?? "",
      coverUrl:
        playlist.attributes?.pictureSize?.find((picture) => picture.url)
          ?.url ?? null,
    };
  }

  /**
   * Public embed metadata for a single track. Used to add album art to radio
   * rows without the rate-limited Web API.
   */
  async trackMetadata(rawTrackId: string): Promise<SpotifyCatalogTrack | null> {
    const trackId = rawTrackId.trim();
    if (!trackId) return null;
    const cacheKey = `track-meta:${trackId}`;
    const cached = this.cached<SpotifyCatalogTrack>(cacheKey);
    if (cached) return cached;

    const html = await fetchText(
      `https://open.spotify.com/embed/track/${trackId}`,
    );
    if (!html) return null;
    const entity = parseEmbedNextData(html)?.props?.pageProps?.state?.data?.entity;
    if (!entity || entity.id !== trackId) return null;
    const title = entity.title?.trim() || entity.name?.trim() || "";
    const artists = (entity.artists ?? [])
      .map((artist) => artist.name?.trim() ?? "")
      .filter(Boolean);
    if (!title || artists.length === 0) return null;

    const track: SpotifyCatalogTrack = {
      id: trackId,
      title,
      artist: artists.join(", "),
      artists,
      album: "",
      albumId: null,
      coverUrl: pickEmbedCover(entity),
      durationMs:
        typeof entity.duration === "number" ? entity.duration : 0,
      trackNumber: 0,
      spotifyUrl: `https://open.spotify.com/track/${trackId}`,
      playcount: null,
      releaseDate: entity.releaseDate?.isoString?.slice(0, 10) ?? null,
    };
    return this.remember(cacheKey, track);
  }

  private async radioEmbed(playlistId: string): Promise<{
    name: string;
    coverUrl: string | null;
    tracks: Array<{
      id: string;
      title: string;
      artist: string;
      artists: string[];
      durationMs: number;
      releaseDate: string | null;
    }>;
  }> {
    const html = await fetchText(
      `https://open.spotify.com/embed/playlist/${playlistId}`,
    );
    if (!html) return { name: "", coverUrl: null, tracks: [] };
    const entity = parseEmbedNextData(html)?.props?.pageProps?.state?.data?.entity;
    const tracks = (entity?.trackList ?? []).flatMap((item) => {
      const id = /^spotify:track:([A-Za-z0-9]+)$/.exec(item.uri ?? "")?.[1];
      if (!id) return [];
      const artist = item.subtitle?.replace(/\s+/g, " ").trim() ?? "";
      return [
        {
          id,
          title: item.title?.trim() ?? "",
          artist,
          artists: splitCreditNames(artist),
          durationMs:
            typeof item.duration === "number" ? item.duration : 0,
          releaseDate: null,
        },
      ];
    });
    return {
      name: entity?.name?.trim() ?? "",
      coverUrl: pickImage(entity?.coverArt?.sources),
      tracks,
    };
  }

  async artist(
    rawArtistId: string,
    fallbackName?: string,
  ): Promise<SpotifyArtistCatalog> {
    const artistId = rawArtistId.trim();
    if (!artistId && !fallbackName?.trim()) {
      throw new Error("An artist id or name is required.");
    }
    const cacheKey = artistId
      ? `artist:${artistId}`
      : `artist:name:${fallbackName?.trim().toLocaleLowerCase()}`;
    const cached = this.cached<SpotifyArtistCatalog>(cacheKey);
    if (cached) return cached;

    const warnings: string[] = [];
    let profile: SpotifyArtistSummary | null = null;
    let topTracks: SpotifyCatalogTrack[] = [];
    let partnerTopTracks: SpotifyCatalogTrack[] = [];
    let albums: SpotifyAlbumSummary[] = [];
    let discography: SpotifyWebRelease[] = [];

    if (artistId) {
      const [profileResult, topResult, albumsResult] = await Promise.allSettled([
        this.web<WebArtist>(`/artists/${artistId}`),
        this.web<{ tracks?: WebTrack[] }>(
          `/artists/${artistId}/top-tracks?market=from_token`,
        ),
        this.web<{ items?: WebAlbum[] }>(
          `/artists/${artistId}/albums?include_groups=album,single&limit=50&market=from_token`,
        ),
      ]);

      if (profileResult.status === "fulfilled") {
        profile = normalizeWebArtist(profileResult.value);
      } else {
        warnings.push(errorMessage(profileResult.reason));
      }
      if (topResult.status === "fulfilled") {
        topTracks = (topResult.value.tracks ?? [])
          .map((track) => normalizeWebTrack(track))
          .filter((track): track is SpotifyCatalogTrack => Boolean(track))
          .slice(0, 10);
      }
      if (albumsResult.status === "fulfilled") {
        albums = (albumsResult.value.items ?? [])
          .map(normalizeWebAlbum)
          .filter((album): album is SpotifyAlbumSummary => Boolean(album));
      }
    }

    // The public API is usually 429 for web-player tokens. Reuse the web
    // player's own artist overview query for profile and top tracks, and walk
    // the paginated discography query so every release is listed. The overview
    // only embeds a short preview (about ten albums and ten singles).
    if (artistId) {
      try {
        const client = await this.partner();
        try {
          const data = await client.graphql<PartnerArtistData>(
            "queryArtistOverview",
            {
              uri: `spotify:artist:${artistId}`,
              locale: "",
              preReleaseV2: true,
              includeMusicVideoPreviews: false,
            },
            ARTIST_OVERVIEW_HASH,
          );
          const overview = this.partnerOverview(data);
          if (!profile) profile = overview.artist;
          partnerTopTracks = overview.topTracks;
          const missingAlbums = [
            ...new Set(
              partnerTopTracks
                .filter((track) => !track.album && track.albumId)
                .map((track) => track.albumId as string),
            ),
          ];
          if (missingAlbums.length > 0) {
            const names = await this.albumNames(client, missingAlbums);
            for (const track of partnerTopTracks) {
              if (track.album || !track.albumId) continue;
              track.album = names.get(track.albumId) ?? "";
            }
          }
          if (topTracks.length === 0) {
            topTracks = partnerTopTracks.slice(0, 10);
          }
          if (albums.length === 0) albums = overview.albums;
        } catch (error) {
          warnings.push(
            `Spotify GraphQL artist failed: ${errorMessage(error)}`,
          );
        }

        try {
          discography = await client.artistDiscography(artistId);
        } catch (error) {
          warnings.push(
            `Spotify GraphQL discography failed: ${errorMessage(error)}`,
          );
        }
      } catch (error) {
        warnings.push(`Spotify GraphQL artist failed: ${errorMessage(error)}`);
      }
    }

    // REST top-tracks carry no play counts and occasionally omit the album
    // object. Overlay the partner result so Popular on Spotify has both, then
    // append any partner tracks the REST response left out.
    if (partnerTopTracks.length > 0) {
      const partnerById = new Map(
        partnerTopTracks.map((track) => [track.id, track]),
      );
      const merged = topTracks.map((track) => {
        const partner = partnerById.get(track.id);
        if (!partner) return track;
        partnerById.delete(track.id);
        return {
          ...track,
          album: track.album || partner.album,
          albumId: track.albumId ?? partner.albumId,
          coverUrl: track.coverUrl ?? partner.coverUrl ?? null,
          playcount: track.playcount ?? partner.playcount ?? null,
        };
      });
      merged.push(...partnerById.values());
      topTracks = merged.slice(0, 10);
    }

    if (!profile && fallbackName?.trim()) {
      try {
        const artistSearch = await this.search(fallbackName);
        profile =
          artistSearch.artists.find(
            (artist) =>
              artist.name.toLocaleLowerCase() ===
              fallbackName.trim().toLocaleLowerCase(),
          ) ??
          artistSearch.artists[0] ??
          null;
      } catch {
        // Search already reports its own failure below.
      }
    }

    if (!profile) {
      throw new Error(
        warnings.join(" ") || "Spotify did not return this artist.",
      );
    }

    if (discography.length > 0) {
      albums = discography.map((release) =>
        webReleaseToAlbum(release, profile.name),
      );
    }

    let latestRelease: SpotifyAlbumSummary | null = discography[0]
      ? webReleaseToAlbum(discography[0], profile.name)
      : null;
    if (!latestRelease && artistId) {
      try {
        // Fall back to the dedicated DATE_DESC query when the full
        // discography request failed. It returns the true latest release,
        // unlike the overview's year-only dates.
        const client = await this.partner();
        const [newest] = await client.artistReleases(artistId, 1);
        if (newest) {
          latestRelease = webReleaseToAlbum(newest, profile.name);
        }
      } catch (error) {
        warnings.push(
          `Spotify GraphQL latest release failed: ${errorMessage(error)}`,
        );
      }
    }

    const uniqueTracks = new Map<string, SpotifyCatalogTrack>();
    for (const track of topTracks) {
      if (!uniqueTracks.has(track.id)) uniqueTracks.set(track.id, track);
    }
    const uniqueAlbums = new Map<string, SpotifyAlbumSummary>();
    for (const album of albums) {
      if (!uniqueAlbums.has(album.id)) uniqueAlbums.set(album.id, album);
    }
    if (latestRelease) {
      const existing = uniqueAlbums.get(latestRelease.id);
      uniqueAlbums.set(
        latestRelease.id,
        existing
          ? {
              ...existing,
              releaseDate: latestRelease.releaseDate,
              releaseDatePrecision: latestRelease.releaseDatePrecision,
            }
          : latestRelease,
      );
    }
    const albumList = [...uniqueAlbums.values()];
    if (latestRelease) {
      const index = albumList.findIndex(
        (album) => album.id === latestRelease?.id,
      );
      if (index > 0) {
        const [newest] = albumList.splice(index, 1);
        albumList.unshift(newest);
      }
    }

    const result: SpotifyArtistCatalog = {
      artist: profile,
      topTracks: [...uniqueTracks.values()].slice(0, 10),
      albums: albumList,
      latestRelease,
      warnings: visibleWarnings(warnings),
    };
    this.artistCache?.remember(profile);
    return this.remember(cacheKey, result);
  }

  async album(
    rawAlbumId: string,
    fallback?: {
      artist?: string;
      album?: string;
      coverUrl?: string | null;
      releaseDate?: string;
      totalTracks?: number;
    },
  ): Promise<SpotifyAlbumCatalog> {
    const albumId = rawAlbumId.trim();
    if (!albumId) throw new Error("An album id is required.");
    const cacheKey = `album:${albumId}`;
    const cached = this.cached<SpotifyAlbumCatalog>(cacheKey);
    if (cached) return cached;

    const warnings: string[] = [];
    let album: SpotifyAlbumSummary | null = null;
    let tracks: SpotifyCatalogTrack[] = [];

    try {
      const data = await this.web<WebAlbumDetails>(`/albums/${albumId}`);
      album = normalizeWebAlbum(data);
      const webTracks = [...(data.tracks?.items ?? [])];
      const total = data.tracks?.total ?? album?.totalTracks ?? webTracks.length;
      const pageSize = data.tracks?.limit ?? 50;
      const baseOffset = data.tracks?.offset ?? 0;
      // The album endpoint returns the first 50 tracks only. Keep paging so
      // long albums still get a complete tracklist.
      while (pageSize > 0 && baseOffset + webTracks.length < total) {
        const offset = baseOffset + webTracks.length;
        const page = await this.web<WebAlbumTracksPage>(
          `/albums/${albumId}/tracks?limit=${pageSize}&offset=${offset}`,
        );
        const items = page.items ?? [];
        if (items.length === 0) break;
        webTracks.push(...items);
        if (items.length < pageSize) break;
      }
      tracks = webTracks
        .map((track) =>
          normalizeWebTrack(track, {
            id: albumId,
            name: album?.title ?? fallback?.album ?? "",
            coverUrl: album?.coverUrl ?? fallback?.coverUrl ?? null,
          }),
        )
        .filter((track): track is SpotifyCatalogTrack => Boolean(track));
    } catch (error) {
      warnings.push(errorMessage(error));
    }

    // Always consult the partner album: the REST tracklist has no play counts,
    // and a local match can also fill an album title REST omitted.
    try {
      const client = await this.partner();
      const data = await client.graphql<PartnerAlbumData>(
        "getAlbum",
        {
          uri: `spotify:album:${albumId}`,
          locale: "",
          offset: 0,
          limit: 300,
        },
        ALBUM_HASH,
      );
      const entity = data.albumUnion;
      album = album ?? normalizePartnerAlbum(entity);
      const partnerTracks = (
        entity?.tracksV2?.items ?? entity?.tracks?.items ?? []
      )
        .map((item) => normalizePartnerTrack(item.track))
        .filter((track): track is SpotifyCatalogTrack => Boolean(track));
      const albumTitle =
        album?.title ?? fallback?.album ?? entity?.name?.trim() ?? "";
      const albumArtist = album?.artist ?? fallback?.artist ?? "";
      const coverUrl = album?.coverUrl ?? fallback?.coverUrl ?? null;

      if (tracks.length === 0) {
        tracks = partnerTracks.map((track) => ({
          ...track,
          artist: track.artist || albumArtist,
          artists:
            track.artists.length > 0
              ? track.artists
              : albumArtist
                ? [albumArtist]
                : [],
          album: track.album || albumTitle,
          albumId: track.albumId ?? albumId,
          coverUrl: track.coverUrl ?? coverUrl,
        }));
      } else if (partnerTracks.length > 0) {
        const partnerById = new Map(
          partnerTracks.map((track) => [track.id, track]),
        );
        tracks = tracks.map((track) => {
          const partner = partnerById.get(track.id);
          if (!partner) return track;
          return {
            ...track,
            album: track.album || partner.album || albumTitle,
            albumId: track.albumId ?? partner.albumId ?? albumId,
            coverUrl: track.coverUrl ?? partner.coverUrl ?? coverUrl,
            playcount: track.playcount ?? partner.playcount ?? null,
          };
        });
      }
    } catch (error) {
      if (!album || tracks.length === 0) {
        warnings.push(`Spotify GraphQL album failed: ${errorMessage(error)}`);
      }
    }

    if (tracks.length === 0) {
      try {
        tracks = await this.albumTracks(albumId, {
          artist: fallback?.artist ?? album?.artist ?? "",
          album: fallback?.album ?? album?.title ?? "",
          coverUrl: fallback?.coverUrl ?? album?.coverUrl ?? null,
        });
      } catch (error) {
        warnings.push(errorMessage(error));
      }
    }

    if (!album) {
      const title = fallback?.album?.trim() ?? "";
      const artist = fallback?.artist?.trim() ?? "";
      if (!title) {
        throw new Error(
          warnings.join(" ") || "Spotify did not return this album.",
        );
      }
      album = {
        id: albumId,
        title,
        artist,
        artists: artist ? [artist] : [],
        releaseDate: fallback?.releaseDate ?? "",
        releaseDatePrecision: "year",
        coverUrl: fallback?.coverUrl ?? null,
        spotifyUrl: `https://open.spotify.com/album/${albumId}`,
        totalTracks: fallback?.totalTracks ?? tracks.length,
        type: "ALBUM",
      };
    }

    const result: SpotifyAlbumCatalog = {
      album: {
        ...album,
        totalTracks: album.totalTracks || tracks.length,
        coverUrl: album.coverUrl ?? fallback?.coverUrl ?? null,
      },
      tracks,
      warnings: visibleWarnings(warnings),
    };
    return this.remember(cacheKey, result);
  }

  async albumTracks(
    rawAlbumId: string,
    fallback?: { artist?: string; album?: string; coverUrl?: string | null },
  ): Promise<SpotifyCatalogTrack[]> {
    const albumId = rawAlbumId.trim();
    if (!albumId) throw new Error("An album id is required.");
    const cacheKey = `album-tracks:${albumId}`;
    const cached = this.cached<SpotifyCatalogTrack[]>(cacheKey);
    if (cached) return cached;

    const warnings: string[] = [];
    try {
      const data = await this.web<WebAlbumDetails>(`/albums/${albumId}`);
      const album = normalizeWebAlbum(data);
      const webTracks = [...(data.tracks?.items ?? [])];
      const total = data.tracks?.total ?? album?.totalTracks ?? webTracks.length;
      const pageSize = data.tracks?.limit ?? 50;
      const baseOffset = data.tracks?.offset ?? 0;
      while (pageSize > 0 && baseOffset + webTracks.length < total) {
        const offset = baseOffset + webTracks.length;
        const page = await this.web<WebAlbumTracksPage>(
          `/albums/${albumId}/tracks?limit=${pageSize}&offset=${offset}`,
        );
        const items = page.items ?? [];
        if (items.length === 0) break;
        webTracks.push(...items);
        if (items.length < pageSize) break;
      }
      const tracks = webTracks
        .map((track) =>
          normalizeWebTrack(track, {
            id: albumId,
            name: album?.title ?? fallback?.album ?? "",
            coverUrl: album?.coverUrl ?? fallback?.coverUrl ?? null,
          }),
        )
        .filter((track): track is SpotifyCatalogTrack => Boolean(track));
      if (tracks.length > 0) return this.remember(cacheKey, tracks);
    } catch (error) {
      warnings.push(errorMessage(error));
    }

    try {
      const client = await this.partner();
      const tracks = await client.albumTracks(
        albumId,
        fallback?.artist ?? "",
      );
      const normalized = tracks.map((track) => ({
        id: track.id,
        title: track.title,
        artist: track.artist,
        artists: track.artists,
        album: fallback?.album ?? "",
        albumId,
        coverUrl: fallback?.coverUrl ?? null,
        durationMs: track.durationMs,
        trackNumber: track.trackNumber,
        spotifyUrl: track.spotifyUrl,
        playcount: track.playcount ?? null,
      }));
      if (normalized.length > 0) {
        return this.remember(cacheKey, normalized);
      }
    } catch (error) {
      warnings.push(`Spotify GraphQL album failed: ${errorMessage(error)}`);
    }

    throw new Error(
      warnings.join(" ") || "Spotify did not return album tracks.",
    );
  }

  async resolveArtist(
    name: string,
  ): Promise<SpotifyArtistSummary | null> {
    const result = await this.search(name);
    const normalized = name.trim().toLocaleLowerCase();
    return (
      result.artists.find(
        (artist) => artist.name.trim().toLocaleLowerCase() === normalized,
      ) ??
      result.artists[0] ??
      null
    );
  }

  dispose(): void {
    this.partnerClient?.dispose();
    this.partnerClient = null;
    this.partnerKey = "";
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.cache.clear();
  }
}
