import { randomUUID } from "node:crypto";

import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Session,
} from "electron";

import { withHiddenSpotifyWindow } from "./spotify-hidden-window.cjs";

const PARTNER_ENDPOINT =
  "https://api-partner.spotify.com/pathfinder/v2/query";
const PARTITION = "lyrics-plus-spotify-releases";
const REQUEST_TIMEOUT_MS = 20_000;
const HEADER_TTL_MS = 20 * 60 * 1000;
const HIDDEN_WINDOW_TIMEOUT_MS = 15_000;
/**
 * Artist pages render one card per release. Cap the walk so a malformed or
 * repeating partner response cannot turn into an unbounded request loop.
 */
const DISCOGRAPHY_MAX_RELEASES = 80;
const DISCOGRAPHY_MAX_PAGES = 4;

const HASHES = {
  profileAttributes:
    "08ffb4730af3746e04a8301396f20875dbbce10c75243803091a9274eacc8ac0",
  queryArtistDiscographyAll:
    "5e07d323febb57b4a56a42abbf781490e58764aa45feb6e3dc0591564fc56599",
  queryAlbumTracks:
    "0b6ce3511e1b02e4a40fa95440f992acbe85080eb308af9194322d708fc1914f",
  searchArtists:
    "7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d",
  library:
    "896ebcb47815681340860d121cb5d494e157e2a78d3950385cd54e0393c67148",
} as const;

/**
 * Persisted-query hash for the web player home feed. Spotify rotates this
 * with web player releases; `homeFeed` re-captures the live value when the
 * shipped one is rejected.
 */
const HOME_HASH =
  "e8cedfc1aa7cc8bad7a83a3f39456164fbca7eb92dd626640a5910991ec898c0";

export interface SpotifyWebDeps {
  BrowserWindow: new (
    options: BrowserWindowConstructorOptions,
  ) => BrowserWindow;
  session: {
    defaultSession: Session;
    fromPartition(partition: string): Session;
  };
}

export interface SpotifyWebProfile {
  id: string;
  name: string;
  imageUrl: string | null;
}

export interface SpotifyWebRelease {
  id: string;
  title: string;
  type: string;
  releaseDate: string;
  releaseDatePrecision: "year" | "month" | "day";
  coverUrl: string | null;
  spotifyUrl: string;
  totalTracks: number;
}

export interface SpotifyWebTrack {
  id: string;
  title: string;
  artist: string;
  /** Every credited artist, in Spotify order. */
  artists: string[];
  trackNumber: number;
  durationMs: number;
  spotifyUrl: string;
  playcount?: number | null;
}

interface ImageSource {
  url?: string;
  width?: number;
  height?: number;
}

interface PartnerRelease {
  id?: string;
  name?: string;
  type?: string;
  uri?: string;
  date?: {
    isoString?: string;
    precision?: string;
    year?: number;
  };
  coverArt?: { sources?: ImageSource[] };
  tracks?: { totalCount?: number };
}

interface PartnerDiscographyData {
  artistUnion?: {
    discography?: {
      all?: {
        totalCount?: number;
        items?: Array<{ releases?: { items?: PartnerRelease[] } }>;
      };
    };
  };
}

interface PartnerTrack {
  uri?: string;
  name?: string;
  trackNumber?: number;
  mediaType?: string;
  duration?: { totalMilliseconds?: number };
  playcount?: number | string | null;
  artists?: {
    items?: Array<{ profile?: { name?: string } }>;
  };
}

interface PartnerSearchArtist {
  __typename?: string;
  data?: {
    profile?: { name?: string };
    uri?: string;
    visuals?: {
      avatarImage?: { sources?: ImageSource[] };
    };
  };
}

type HeaderBag = Record<string, string>;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendQuery(url: string, query: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
}

function headerValue(headers: HeaderBag, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && value) return value;
  }
  return null;
}

function sanitizeHeaders(raw: HeaderBag): HeaderBag {
  const keep = [
    "authorization",
    "client-token",
    "app-platform",
    "spotify-app-version",
    "accept-language",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "user-agent",
    "accept",
    "content-type",
    "origin",
    "referer",
  ];
  const out: HeaderBag = {};
  for (const key of keep) {
    const value = headerValue(raw, key);
    if (value) out[key] = value;
  }
  return out;
}

function pickImage(sources: ImageSource[] | undefined): string | null {
  if (!sources || sources.length === 0) return null;
  const sorted = [...sources].sort(
    (a, b) =>
      (b.width ?? 0) * (b.height ?? 0) -
      (a.width ?? 0) * (a.height ?? 0),
  );
  return sorted.find((source) => source.url)?.url ?? null;
}

function artistIdFromUri(uri: string | undefined): string | null {
  if (!uri) return null;
  const match = /^spotify:artist:([A-Za-z0-9]+)$/.exec(uri);
  return match?.[1] ?? null;
}

function trackIdFromUri(uri: string | undefined): string | null {
  if (!uri) return null;
  const match = /^spotify:track:([A-Za-z0-9]+)$/.exec(uri);
  return match?.[1] ?? null;
}

function albumIdFromUri(uri: string | undefined): string | null {
  if (!uri) return null;
  const match = /^spotify:album:([A-Za-z0-9]+)$/.exec(uri);
  return match?.[1] ?? null;
}

/** Partner play counts arrive as a number, but older responses used strings. */
function playcountValue(
  value: number | string | null | undefined,
): number | null {
  const count = typeof value === "number" ? value : Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.trunc(count) : null;
}

function releaseDateFromPartner(
  release: PartnerRelease,
): Pick<SpotifyWebRelease, "releaseDate" | "releaseDatePrecision"> {
  const iso = release.date?.isoString ?? "";
  const precision =
    release.date?.precision === "YEAR"
      ? "year"
      : release.date?.precision === "MONTH"
        ? "month"
        : "day";
  if (iso) {
    if (precision === "year") {
      return { releaseDate: iso.slice(0, 4), releaseDatePrecision: precision };
    }
    if (precision === "month") {
      return { releaseDate: iso.slice(0, 7), releaseDatePrecision: precision };
    }
    return { releaseDate: iso.slice(0, 10), releaseDatePrecision: precision };
  }
  if (release.date?.year) {
    return {
      releaseDate: String(release.date.year),
      releaseDatePrecision: "year",
    };
  }
  return { releaseDate: "", releaseDatePrecision: "year" };
}

function releasesFromDiscography(
  data: PartnerDiscographyData,
): SpotifyWebRelease[] {
  const releases: SpotifyWebRelease[] = [];
  for (const group of data.artistUnion?.discography?.all?.items ?? []) {
    for (const release of group.releases?.items ?? []) {
      const id = release.id ?? albumIdFromUri(release.uri);
      const title = release.name?.trim();
      if (!id || !title) continue;
      const date = releaseDateFromPartner(release);
      releases.push({
        id,
        title,
        type: release.type ?? "ALBUM",
        ...date,
        coverUrl: pickImage(release.coverArt?.sources),
        spotifyUrl: `https://open.spotify.com/album/${id}`,
        totalTracks: release.tracks?.totalCount ?? 0,
      });
    }
  }
  return releases;
}

/**
 * Minimal client for the authenticated Spotify web player's partner API.
 *
 * Public Web API requests are rate limited for web-player tokens, while the
 * first-party web player keeps working. A hidden BrowserWindow supplies the
 * short-lived authorization/client-token headers; GraphQL queries are then
 * replayed from the main process.
 */
export class SpotifyWebClient {
  private session: Session | null = null;
  private headers: HeaderBag | null = null;
  private headersCapturedAt = 0;
  private credentials = "";
  private capturing: Promise<void> | null = null;
  private homeQuery: {
    hash: string;
    variables: Record<string, unknown>;
  } | null = null;
  private capturingHome: Promise<void> | null = null;

  constructor(private readonly deps: SpotifyWebDeps) {}

  async configure(spDc: string, spKey: string): Promise<void> {
    if (!spDc || !spKey) {
      throw new Error(
        "Spotify is not connected. Open Settings → Providers and sign in first.",
      );
    }
    const key = `${spDc}\u0000${spKey}`;
    if (this.session && this.credentials === key) return;
    this.credentials = key;
    this.headers = null;
    this.headersCapturedAt = 0;
    this.username = null;
    this.session = this.deps.session.fromPartition(PARTITION);
    await this.installCookies(spDc, spKey);
  }

  private async installCookies(spDc: string, spKey: string): Promise<void> {
    const ses = this.session;
    if (!ses) throw new Error("Spotify web session is not ready.");
    const expirationDate = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365;
    for (const [name, value] of [
      ["sp_dc", spDc],
      ["sp_key", spKey],
    ] as const) {
      try {
        await ses.cookies.set({
          url: "https://open.spotify.com",
          name,
          value,
          domain: ".spotify.com",
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "no_restriction",
          expirationDate,
        });
      } catch (error) {
        console.warn(`[spotify-web] could not set ${name} cookie:`, error);
      }
    }
  }

  private async ensureHeaders(force = false): Promise<HeaderBag> {
    if (this.capturing) await this.capturing;
    if (
      !force &&
      this.headers &&
      Date.now() - this.headersCapturedAt < HEADER_TTL_MS
    ) {
      return this.headers;
    }
    this.capturing = this.captureHeaders().finally(() => {
      this.capturing = null;
    });
    await this.capturing;
    if (!this.headers) {
      throw new Error(
        "Spotify did not return an authenticated web session. Open Settings → Providers and sign in again.",
      );
    }
    return this.headers;
  }

  private async captureHeaders(): Promise<void> {
    if (!this.session) throw new Error("Spotify web session is not ready.");

    // A capture must not keep a stale header bag: the listener below only
    // accepts the first authenticated request it sees.
    this.headers = null;
    this.headersCapturedAt = 0;

    let settle: (() => void) | null = null;
    const captured = new Promise<void>((resolve) => {
      settle = resolve;
    });

    try {
      await withHiddenSpotifyWindow(
        this.deps,
        { partition: PARTITION, timeoutMs: HIDDEN_WINDOW_TIMEOUT_MS },
        async ({ window, session, timeoutMs }) => {
          const listener = (
            details: Electron.OnBeforeSendHeadersListenerDetails,
            callback: (response: Electron.BeforeSendResponse) => void,
          ): void => {
            try {
              if (
                !this.headers &&
                details.method === "POST" &&
                details.url.includes("api-partner.spotify.com")
              ) {
                const headers = sanitizeHeaders(details.requestHeaders);
                if (headers.authorization) {
                  this.headers = headers;
                  this.headersCapturedAt = Date.now();
                  settle?.();
                }
              }
            } catch {
              // Never let a webRequest listener throw.
            }
            callback({ requestHeaders: details.requestHeaders });
          };

          session.webRequest.onBeforeSendHeaders(
            { urls: ["https://api-partner.spotify.com/*"] },
            listener,
          );

          try {
            void window
              .loadURL("https://open.spotify.com/collection/artists")
              .catch(() => undefined);
            // Give the page time to issue its own partner request, but stop a
            // little before the controller's hard cap so this job can fail
            // cleanly instead of being aborted mid-flight.
            await Promise.race([
              captured,
              delay(Math.max(1_000, timeoutMs - 750)),
            ]);
          } finally {
            try {
              session.webRequest.onBeforeSendHeaders(null);
            } catch {
              // Listener already removed.
            }
          }
        },
      );
    } catch (error) {
      this.headers = null;
      this.headersCapturedAt = 0;
      throw error;
    }
  }

  private async requestHeaders(force = false): Promise<HeaderBag> {
    const headers = await this.ensureHeaders(force);
    return {
      ...headers,
      accept: "application/json",
      "content-type": "application/json;charset=UTF-8",
      origin: "https://open.spotify.com",
      referer: "https://open.spotify.com/",
    };
  }

  private async query<T>(
    operationName: string,
    variables: Record<string, unknown>,
    sha256Hash: string,
  ): Promise<T> {    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // Header capture has its own 15 second hidden-window budget. Keep it
        // outside the request timeout, otherwise the first synced artist
        // batch aborts before its GraphQL request even starts.
        const headers = await this.requestHeaders();
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(),
          REQUEST_TIMEOUT_MS,
        );
        try {
          const response = await fetch(PARTNER_ENDPOINT, {
            method: "POST",
            headers,
            signal: controller.signal,
            body: JSON.stringify({
              variables,
              operationName,
              extensions: {
                persistedQuery: { version: 1, sha256Hash },
              },
            }),
          });
          if (response.status === 401 || response.status === 403) {
            this.headers = null;
            lastError = new Error(
              `Spotify session expired (${response.status}).`,
            );
            continue;
          }
          const text = await response.text();
          if (!response.ok) {
            throw new Error(
              `Spotify web API ${response.status}: ${
                text.slice(0, 240) || response.statusText
              }`,
            );
          }
          const parsed = JSON.parse(text) as {
            data?: T;
            errors?: Array<{ message?: string }>;
          };
          if (!parsed.data) {
            const message = parsed.errors?.[0]?.message;
            throw new Error(
              message
                ? `Spotify web API: ${message}`
                : "Spotify web API returned no data.",
            );
          }
          return parsed.data;
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt === 0) await delay(500);
      }
    }
    throw lastError ?? new Error("Spotify web request failed.");
  }

  /** Replay a first-party persisted GraphQL query with the captured session. */
  async graphql<T>(
    operationName: string,
    variables: Record<string, unknown>,
    sha256Hash: string,
  ): Promise<T> {
    return this.query<T>(operationName, variables, sha256Hash);
  }

  /**
   * Authenticated GET against Spotify's first-party spclient endpoints. Uses
   * the same web-player headers as the partner GraphQL client, so radio and
   * playlist requests do not hit the public Web API rate limit.
   */
  async spclient<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith("http")
      ? pathOrUrl
      : `https://spclient.wg.spotify.com${pathOrUrl}`;
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const headers = { ...(await this.ensureHeaders(attempt > 0)) };
      delete headers["content-type"];
      headers.accept = "application/json";
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          headers,
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
          this.headers = null;
          lastError = new Error(
            `Spotify session expired (${response.status}).`,
          );
          continue;
        }
        const text = await response.text();
        if (!response.ok) {
          throw new Error(
            `Spotify spclient ${response.status}: ${
              text.slice(0, 240) || response.statusText
            }`,
          );
        }
        return JSON.parse(text) as T;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt === 0) await delay(500);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError ?? new Error("Spotify spclient request failed.");
  }

  private username: string | null = null;

  /** Signed-in Spotify username, for matching the desktop client account. */
  async getUsername(): Promise<string> {
    return this.currentUsername();
  }

  /** Signed-in account id and display name for the settings card. */
  async getProfile(): Promise<{ id: string; displayName: string }> {
    const data = await this.query<{
      me?: { profile?: { username?: string; name?: string } };
    }>("profileAttributes", {}, HASHES.profileAttributes);
    const username = data.me?.profile?.username?.trim();
    if (!username) {
      throw new Error("Spotify did not return the signed-in profile.");
    }
    this.username = username;
    return {
      id: username,
      displayName: data.me?.profile?.name?.trim() || username,
    };
  }

  private async currentUsername(): Promise<string> {
    if (this.username) return this.username;
    const data = await this.query<{
      me?: { profile?: { username?: string } };
    }>("profileAttributes", {}, HASHES.profileAttributes);
    const username = data.me?.profile?.username?.trim();
    if (!username) {
      throw new Error("Spotify did not return the signed-in profile.");
    }
    this.username = username;
    return username;
  }

  private async followingPage(url: string): Promise<{
    profiles?: Array<{
      uri?: string;
      name?: string;
      image_url?: string;
      is_following?: boolean;
    }>;
    next?: string | null;
    total?: number;
    has_more?: boolean;
    hasMore?: boolean;
    limit?: number;
  }> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        REQUEST_TIMEOUT_MS,
      );
      try {
        const headers = { ...(await this.ensureHeaders(attempt > 0)) };
        delete headers["content-type"];
        headers.accept = "application/json";
        const response = await fetch(url, {
          headers,
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
          this.headers = null;
          this.username = null;
          lastError = new Error(
            `Spotify following list is unavailable (${response.status}).`,
          );
          continue;
        }
        const text = await response.text();
        if (!response.ok) {
          throw new Error(
            `Spotify following list ${response.status}: ${text.slice(0, 240)}`,
          );
        }
        return JSON.parse(text);
      } catch (error) {
        lastError =
          error instanceof Error ? error : new Error(String(error));
        if (attempt === 0) await delay(500);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError ?? new Error("Could not load followed artists.");
  }

  async following(): Promise<SpotifyWebProfile[]> {
    const username = await this.currentUsername();
    const byId = new Map<string, SpotifyWebProfile>();
    const visited = new Set<string>();
    let url: string | null =
      `https://spclient.wg.spotify.com/user-profile-view/v3/profile/${encodeURIComponent(username)}/following?market=from_token`;
    let offset = 0;

    for (let page = 0; url && page < 50; page += 1) {
      if (visited.has(url)) break;
      visited.add(url);
      const before = byId.size;
      const parsed = await this.followingPage(url);
      const profiles = parsed.profiles ?? [];
      for (const profile of profiles) {
        if (profile.is_following === false) continue;
        const id = artistIdFromUri(profile.uri);
        const name = profile.name?.trim();
        if (!id || !name || byId.has(id)) continue;
        byId.set(id, {
          id,
          name,
          imageUrl: profile.image_url ?? null,
        });
      }

      let next: string | null =
        typeof parsed.next === "string" ? parsed.next : null;
      const total =
        typeof parsed.total === "number" ? parsed.total : null;
      const hasMore =
        parsed.has_more === true || parsed.hasMore === true;
      if (
        !next &&
        profiles.length > 0 &&
        (hasMore || (total !== null && profiles.length < total))
      ) {
        offset += profiles.length;
        next = appendQuery(url, `offset=${offset}&limit=50`);
      }

      if (!next) break;
      // Some partner responses return the entire list for every offset and
      // ignore the pagination parameters. Stop if a page makes no progress.
      if (page > 0 && byId.size === before && profiles.length > 0) break;
      url = next.startsWith("http")
        ? next
        : new URL(next, "https://spclient.wg.spotify.com").toString();
    }

    return [...byId.values()];
  }

  async artistReleases(
    artistId: string,
    limit = 6,
    offset = 0,
  ): Promise<SpotifyWebRelease[]> {
    const data = await this.query<PartnerDiscographyData>(
      "queryArtistDiscographyAll",
      {
        uri: `spotify:artist:${artistId}`,
        offset,
        limit,
        order: "DATE_DESC",
      },
      HASHES.queryArtistDiscographyAll,
    );

    return releasesFromDiscography(data);
  }

  /**
   * The artist overview query only embeds a short preview of the discography
   * (roughly ten albums and ten singles). The dedicated DATE_DESC query is
   * paginated, so walk every page to keep artist pages complete.
   */
  async artistDiscography(
    artistId: string,
    pageSize = 50,
  ): Promise<SpotifyWebRelease[]> {
    const byId = new Map<string, SpotifyWebRelease>();
    let offset = 0;

    for (let page = 0; page < DISCOGRAPHY_MAX_PAGES; page += 1) {
      const data = await this.query<PartnerDiscographyData>(
        "queryArtistDiscographyAll",
        {
          uri: `spotify:artist:${artistId}`,
          offset,
          limit: pageSize,
          order: "DATE_DESC",
        },
        HASHES.queryArtistDiscographyAll,
      );

      const groups = data.artistUnion?.discography?.all?.items ?? [];
      const total = data.artistUnion?.discography?.all?.totalCount;
      const before = byId.size;
      for (const release of releasesFromDiscography(data)) {
        if (byId.size >= DISCOGRAPHY_MAX_RELEASES) break;
        if (byId.has(release.id)) continue;
        byId.set(release.id, release);
      }

      // Stop when the catalog is exhausted, when Spotify ignores the offset
      // and repeats a page, or when the UI cap is reached.
      if (groups.length === 0 || byId.size === before) break;
      if (byId.size >= DISCOGRAPHY_MAX_RELEASES) break;
      offset += groups.length;
      if (typeof total === "number" && offset >= total) break;
    }

    return [...byId.values()];
  }

  async albumTracks(
    albumId: string,
    fallbackArtist: string,
  ): Promise<SpotifyWebTrack[]> {
    const data = await this.query<{
      albumUnion?: {
        tracksV2?: { items?: Array<{ track?: PartnerTrack }> };
      };
    }>(
      "queryAlbumTracks",
      { uri: `spotify:album:${albumId}`, offset: 0, limit: 300 },
      HASHES.queryAlbumTracks,
    );

    const tracks: SpotifyWebTrack[] = [];
    for (const item of data.albumUnion?.tracksV2?.items ?? []) {
      const track = item.track;
      if (!track) continue;
      if (track.mediaType && track.mediaType !== "AUDIO") continue;
      const id = trackIdFromUri(track.uri);
      const title = track.name?.trim();
      if (!id || !title) continue;
      const artists: string[] = [];
      for (const item of track.artists?.items ?? []) {
        const name = item.profile?.name?.trim();
        if (name && !artists.includes(name)) artists.push(name);
      }
      tracks.push({
        id,
        title,
        artist: artists.join(", ") || fallbackArtist,
        artists,
        trackNumber: track.trackNumber ?? 0,
        durationMs: track.duration?.totalMilliseconds ?? 0,
        spotifyUrl: `https://open.spotify.com/track/${id}`,
        playcount: playcountValue(track.playcount),
      });
    }
    return tracks;
  }

  async searchArtists(
    term: string,
    limit = 10,
  ): Promise<SpotifyWebProfile[]> {
    const data = await this.query<{
      searchV2?: {
        artists?: { items?: PartnerSearchArtist[] };
      };
    }>(
      "searchArtists",
      {
        searchTerm: term,
        offset: 0,
        limit,
        numberOfTopResults: limit,
      },
      HASHES.searchArtists,
    );

    const artists: SpotifyWebProfile[] = [];
    for (const item of data.searchV2?.artists?.items ?? []) {
      const artist = item.data;
      const id = artistIdFromUri(artist?.uri);
      const name = artist?.profile?.name?.trim();
      if (!id || !name) continue;
      artists.push({
        id,
        name,
        imageUrl: pickImage(artist?.visuals?.avatarImage?.sources),
      });
    }
    return artists;
  }

  async setArtistFollow(artistId: string, following: boolean): Promise<void> {
    await this.query<Record<string, unknown>>(
      following ? "addToLibrary" : "removeFromLibrary",
      {
        libraryItemUris: [`spotify:artist:${artistId}`],
        interactionId: null,
      },
      HASHES.library,
    );
  }

  /** Add or remove a track from the signed-in account's Liked Songs. */
  async setTrackSaved(trackId: string, saved: boolean): Promise<void> {
    await this.query<Record<string, unknown>>(
      saved ? "addToLibrary" : "removeFromLibrary",
      {
        libraryItemUris: [`spotify:track:${trackId}`],
        interactionId: null,
      },
      HASHES.library,
    );
  }

  /**
   * Home feed ("Made for you", daily mixes, radios) for the signed-in
   * account. The persisted-query hash changes with web player releases, so a
   * rejected hash is re-captured from a real home page load and retried.
   */
  async homeFeed<T>(): Promise<T> {
    const variables = {
      includeHomeChapterVideoCards: false,
      homeEndUserIntegration: "INTEGRATION_WEB_PLAYER",
      timeZone:
        Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      sp_t: randomUUID(),
      facet: "",
      sectionItemsLimit: 10,
      includeEpisodeContentRatingsV2: true,
    };
    try {
      return await this.query<T>("home", variables, HOME_HASH);
    } catch (error) {
      await this.captureHomeQuery();
      if (!this.homeQuery) throw error;
      return this.query<T>(
        "home",
        this.homeQuery.variables,
        this.homeQuery.hash,
      );
    }
  }

  private async captureHomeQuery(): Promise<void> {
    if (this.capturingHome) {
      await this.capturingHome;
      return;
    }
    this.capturingHome = this.doCaptureHomeQuery().finally(() => {
      this.capturingHome = null;
    });
    await this.capturingHome;
  }

  private async doCaptureHomeQuery(): Promise<void> {
    if (!this.session) throw new Error("Spotify web session is not ready.");
    let captured: {
      hash: string;
      variables: Record<string, unknown>;
    } | null = null;
    try {
      await withHiddenSpotifyWindow(
        this.deps,
        { partition: PARTITION, timeoutMs: HIDDEN_WINDOW_TIMEOUT_MS },
        async ({ window, session, timeoutMs }) => {
          let settle: (() => void) | null = null;
          const done = new Promise<void>((resolve) => {
            settle = resolve;
          });
          const listener = (
            details: Electron.OnBeforeRequestListenerDetails,
            callback: (response: Electron.CallbackResponse) => void,
          ): void => {
            try {
              if (
                !captured &&
                details.method === "POST" &&
                details.url.includes("api-partner.spotify.com")
              ) {
                const chunks = details.uploadData ?? [];
                const body = Buffer.concat(
                  chunks
                    .filter((chunk) => chunk.bytes)
                    .map((chunk) => chunk.bytes),
                ).toString("utf8");
                if (body) {
                  const parsed = JSON.parse(body) as {
                    operationName?: string;
                    variables?: Record<string, unknown>;
                    extensions?: {
                      persistedQuery?: { sha256Hash?: string };
                    };
                  };
                  const hash =
                    parsed.extensions?.persistedQuery?.sha256Hash;
                  if (parsed.operationName === "home" && hash) {
                    captured = {
                      hash,
                      variables: parsed.variables ?? {},
                    };
                    settle?.();
                  }
                }
              }
            } catch {
              // Never let a capture listener throw.
            }
            callback({});
          };

          session.webRequest.onBeforeRequest(
            { urls: ["https://api-partner.spotify.com/*"] },
            listener,
          );

          try {
            void window
              .loadURL("https://open.spotify.com/")
              .catch(() => undefined);
            await Promise.race([
              done,
              delay(Math.max(1_000, timeoutMs - 750)),
            ]);
          } finally {
            try {
              session.webRequest.onBeforeRequest(null);
            } catch {
              // Listener already removed.
            }
          }
        },
      );
    } catch {
      // A failed capture must not mask the original query error.
    }
    this.homeQuery = captured;
  }

  dispose(): void {
    this.headers = null;
    this.headersCapturedAt = 0;
    this.credentials = "";
    this.username = null;
    this.session = null;
    this.homeQuery = null;
    this.capturingHome = null;
  }
}
