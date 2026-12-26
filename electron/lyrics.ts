import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { BrowserWindow, net, session } from "electron";
import { parseFile } from "music-metadata";

import { areArtistsMatching } from "../shared/translit";
import * as spotifyAuth from "./spotify-auth.cjs";
import type { LibraryStore } from "./store";
import type { CachedLyrics, LyricsPayload, TrackRecord } from "./types";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const LRC_PATTERN = /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/;

type ProviderId =
  | "lrclib"
  | "spotify"
  | "apple"
  | "musixmatch"
  | "embedded"
  | "genius";

interface ProviderSetting {
  id: ProviderId;
  enabled: boolean;
}

const DEFAULT_PROVIDERS: ProviderSetting[] = [
  { id: "lrclib", enabled: true },
  { id: "spotify", enabled: false },
  { id: "apple", enabled: false },
  { id: "musixmatch", enabled: false },
  { id: "embedded", enabled: true },
  // Unsynced-only fallback: Genius has no timestamps, so it runs last.
  { id: "genius", enabled: true },
];

function isSynced(content: string): boolean {
  return LRC_PATTERN.test(content);
}

/**
 * A single timestamp repeated on every line (usually `<00:00.00>` from a
 * broken tag) matches the LRC pattern but cannot drive playback. Require at
 * least two distinct timestamps before treating content as synced.
 */
function isUsableSynced(content: string): boolean {
  if (!isSynced(content)) return false;
  const seen = new Set<string>();
  for (const match of content.matchAll(
    /\[(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\]/g,
  )) {
    seen.add(match[1]);
    if (seen.size >= 2) return true;
  }
  return false;
}

function buildPayload(
  trackId: number,
  source: string,
  content: string,
  instrumental = false,
): LyricsPayload {
  return {
    trackId,
    source,
    synced: !instrumental && isUsableSynced(content),
    content,
    lineCount: instrumental
      ? 0
      : content.split("\n").filter((line) => line.trim().length > 0).length,
    instrumental,
  };
}

function cache(store: LibraryStore, track: TrackRecord, source: string, content: string): void {
  const entry: CachedLyrics = {
    source,
    synced: isUsableSynced(content),
    content,
    fetchedAt: Date.now(),
  };
  const existing = store.getLyrics(track.id).filter((item) => item.source !== source);
  store.setLyrics(track.id, [entry, ...existing]);
}

function sidecarPath(filePath: string): string {
  return path.join(
    path.dirname(filePath),
    `${path.basename(filePath, path.extname(filePath))}.lrc`,
  );
}

function parseProviders(store: LibraryStore): ProviderSetting[] {
  const raw = store.getSetting("lyrics_providers");
  if (!raw) return DEFAULT_PROVIDERS;
  try {
    const parsed = JSON.parse(raw) as ProviderSetting[];
    if (!Array.isArray(parsed)) return DEFAULT_PROVIDERS;
    const known = new Set(DEFAULT_PROVIDERS.map((provider) => provider.id));
    const valid = parsed
      .filter((item) => item && known.has(item.id))
      .map((item) => ({ id: item.id, enabled: Boolean(item.enabled) }));
    const seen = new Set(valid.map((item) => item.id));
    for (const fallback of DEFAULT_PROVIDERS) {
      if (!seen.has(fallback.id)) valid.push({ ...fallback });
    }
    return valid;
  } catch {
    return DEFAULT_PROVIDERS;
  }
}

function syncedTagToLrc(syncText: Array<{ text: string; timestamp?: number }>): string | null {
  const lines = syncText
    .filter(
      (line) =>
        line.text.trim().length > 0 || typeof line.timestamp === "number",
    )
    .map((line) => {
      const ms = Math.max(0, line.timestamp ?? 0);
      const minutes = Math.floor(ms / 60_000);
      const seconds = Math.floor((ms % 60_000) / 1000);
      const centis = Math.floor((ms % 1000) / 10);
      const text = line.text.trim();
      return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centis).padStart(2, "0")}]${text ? ` ${text}` : ""}`;
    });
  return lines.length > 0 ? lines.join("\n") : null;
}

function distinctSyncTimestamps(
  lines: Array<{ timestamp?: number }>,
): number {
  const seen = new Set<number>();
  for (const line of lines) {
    if (typeof line.timestamp === "number" && Number.isFinite(line.timestamp)) {
      seen.add(Math.max(0, line.timestamp));
    }
  }
  return seen.size;
}

function distinctLrcTimestamps(content: string): number {
  const seen = new Set<string>();
  for (const match of content.matchAll(
    /\[(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\]/g,
  )) {
    seen.add(match[1]);
    if (seen.size >= 2) return 2;
  }
  return seen.size;
}

/** Keep the words, drop LRC metadata and broken per-line/word timestamps. */
function stripLyricMarkup(value: string): string {
  return value
    .replace(/^\s*\[(?:ti|ar|al|by|offset|re|ve|length):[^\]]*\]\s*$/gim, "")
    .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, "")
    .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

async function embeddedLyrics(filePath: string): Promise<string | null> {
  try {
    const metadata = await parseFile(filePath, { duration: false, skipCovers: true });
    const tags = metadata.common.lyrics ?? [];
    for (const tag of tags) {
      const syncText = tag.syncText ?? [];
      // Some taggers write every line at 00:00.00. The words are still
      // readable, but the sync map is unusable, so keep it as plain text and
      // let the online providers supply a timed version.
      if (syncText.length > 0 && distinctSyncTimestamps(syncText) >= 2) {
        const synced = syncedTagToLrc(syncText);
        if (synced) return synced;
      }
      if (tag.text?.trim()) {
        const text = tag.text.trim();
        if (distinctLrcTimestamps(text) >= 2) return text;
        const plain = stripLyricMarkup(text);
        if (plain) return plain;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Track-name normalization (ported from Spicetify Lyrics Plus)               */
/* ------------------------------------------------------------------------- */

export interface CleanTrack {
  title: string;
  artist: string;
}

const FEAT_PATTERN = /\s*[([{]\s*(?:feat|ft|featuring|with)\.?\s+[^)\]}]*[)\]}]/gi;
const TRAILING_FEAT_PATTERN = /\s+(?:feat|ft|featuring)\.?\s+.*$/gi;
const VERSION_PATTERN =
  /\s*[([{]\s*(?:remaster(?:ed)?|remastered\s+\d{4}|live(?:\s+at\s+[^)\]}]*)?|official(?:\s+[^)\]}]*)?|bonus(?:\s+track)?|deluxe(?:\s+edition)?|explicit|clean|mono|stereo|radio\s+edit|extended(?:\s+mix)?|acoustic|instrumental)[^)\]}]*[)\]}]/gi;
const DASH_VERSION_PATTERN =
  /\s+-\s+(?:remaster(?:ed)?(?:\s+\d{4})?|live(?:\s+.*)?|official(?:\s+.*)?|bonus\s+track|radio\s+edit|extended\s+mix|acoustic(?:\s+version)?|instrumental(?:\s+version)?)\s*$/i;

/**
 * Cleans a track title / artist for provider search.
 * Removes features, version tags and excess punctuation while keeping the
 * meaningful words. Returns both cleaned values because artists can carry the
 * same noise (e.g. "Artist feat. Other").
 */
export function cleanTrackTitle(title: string, artist = ""): CleanTrack {
  const clean = (value: string): string =>
    value
      .replace(FEAT_PATTERN, " ")
      .replace(TRAILING_FEAT_PATTERN, " ")
      .replace(VERSION_PATTERN, " ")
      .replace(DASH_VERSION_PATTERN, " ")
      .replace(/[“”"'`´]/g, "")
      .replace(/[^\p{L}\p{N}\s&'-]/gu, " ")
      .replace(/\s*-\s*$/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim()
      .replace(/^[-,.]+|[-,.]+$/g, "")
      .trim();

  return {
    title: clean(title) || title.trim(),
    artist: clean(artist),
  };
}

export function normalizeForMatch(value: string): string {
  // Decompose before cleanTrackTitle's punctuation filter. Otherwise a
  // combining accent becomes a space and splits the word ("пье т" vs "пьет").
  const decomposed = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]+/g, "");
  return cleanTrackTitle(decomposed)
    .title.toLowerCase()
    // Keep letters and digits from every script (Cyrillic titles included).
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function tracksMatch(expectedTitle: string, expectedArtist: string, actualTitle: string, actualArtist: string): boolean {
  const title = normalizeForMatch(expectedTitle);
  const actual = normalizeForMatch(actualTitle);
  if (!title || !actual) return false;
  const titleOk = actual === title || actual.includes(title) || title.includes(actual);
  if (!titleOk) return false;
  const artist = normalizeForMatch(expectedArtist);
  const actualArt = normalizeForMatch(actualArtist);
  if (!artist || !actualArt) return true;
  return (
    actualArt === artist ||
    actualArt.includes(artist) ||
    artist.includes(actualArt) ||
    actualArt.split(" ").some((part) => part.length > 2 && artist.includes(part))
  );
}

/* ------------------------------------------------------------------------- */
/* LRCLIB — three-step search with duration matching                          */
/* ------------------------------------------------------------------------- */

interface LrclibRecord {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
}

const LRCLIB_HEADERS = { "User-Agent": USER_AGENT, Accept: "application/json" };
const LRCLIB_TIMEOUT = 9_000;

function trackDurationSeconds(track: TrackRecord): number | null {
  const seconds = Math.round((track.durationMs ?? 0) / 1000);
  return seconds > 0 ? seconds : null;
}

async function lrclibGet(params: Record<string, string>): Promise<LrclibRecord | null> {
  const query = new URLSearchParams(params);
  const response = await fetch(`https://lrclib.net/api/get?${query.toString()}`, {
    headers: LRCLIB_HEADERS,
    signal: AbortSignal.timeout(LRCLIB_TIMEOUT),
  });
  if (!response.ok) return null;
  return (await response.json()) as LrclibRecord;
}

async function fetchLrclib(
  track: TrackRecord,
): Promise<{ content: string; instrumental: boolean } | null> {
  const cleaned = cleanTrackTitle(track.title, track.artist);
  const duration = trackDurationSeconds(track);

  // A plain result from /api/get is a fallback, not the final answer. LRCLIB
  // often has a synced record under the same names, so the search below must
  // still run. This matters for tracks whose exact record only has plainLyrics.
  let fallbackPlain: { content: string; instrumental: boolean } | null = null;

  const acceptRecord = (
    record: LrclibRecord | null,
  ): { content: string; instrumental: boolean } | null => {
    if (!record) return null;
    if (record.instrumental) return { content: "", instrumental: true };
    const synced = record.syncedLyrics?.trim();
    if (synced) return { content: synced, instrumental: false };
    const plain = record.plainLyrics?.trim();
    if (plain && !fallbackPlain) {
      fallbackPlain = { content: plain, instrumental: false };
    }
    return null;
  };

  try {
    // Step 1: exact metadata match, including duration.
    if (duration !== null) {
      const exact = await lrclibGet({
        artist_name: track.artist || cleaned.artist,
        track_name: track.title,
        duration: String(duration),
      });
      const result = acceptRecord(exact);
      if (result) return result;
    }

    // Step 2: same request without duration, using cleaned names.
    const loose = await lrclibGet({
      artist_name: cleaned.artist || track.artist,
      track_name: cleaned.title,
    });
    const looseResult = acceptRecord(loose);
    if (looseResult) return looseResult;

    // Step 3: full-text search. Prefer a synced record within ±8 seconds of
    // the track length; keep the plain result only when nothing synced exists.
    const query = new URLSearchParams({
      q: [cleaned.artist, cleaned.title].filter(Boolean).join(" "),
    });
    const searchResponse = await fetch(
      `https://lrclib.net/api/search?${query.toString()}`,
      { headers: LRCLIB_HEADERS, signal: AbortSignal.timeout(LRCLIB_TIMEOUT) },
    );
    if (!searchResponse.ok) return fallbackPlain;
    const records = (await searchResponse.json()) as LrclibRecord[];
    if (!Array.isArray(records) || records.length === 0) return fallbackPlain;

    const syncedRecords = records.filter((record) => record.syncedLyrics?.trim());
    const closestSynced =
      duration === null
        ? syncedRecords[0]
        : syncedRecords
            .filter((record) =>
              Number.isFinite(record.duration)
                ? Math.abs((record.duration ?? 0) - duration) <= 8
                : false,
            )
            .sort(
              (a, b) =>
                Math.abs((a.duration ?? 0) - duration) -
                Math.abs((b.duration ?? 0) - duration),
            )[0];
    const synced = closestSynced?.syncedLyrics?.trim();
    if (synced) return { content: synced, instrumental: false };

    if (!fallbackPlain) {
      const plainRecords = records.filter(
        (record) => !record.instrumental && record.plainLyrics?.trim(),
      );
      const closestPlain =
        duration === null
          ? plainRecords[0]
          : plainRecords
              .filter((record) =>
                Number.isFinite(record.duration)
                  ? Math.abs((record.duration ?? 0) - duration) <= 8
                  : false,
              )
              .sort(
                (a, b) =>
                  Math.abs((a.duration ?? 0) - duration) -
                  Math.abs((b.duration ?? 0) - duration),
              )[0];
      const plain = closestPlain?.plainLyrics?.trim();
      if (plain) fallbackPlain = { content: plain, instrumental: false };
    }

    return fallbackPlain;
  } catch (error) {
    console.warn("[lyrics] LRCLIB failed:", error);
    return fallbackPlain;
  }
}

interface SpotifySyllable {
  numChars?: string | number;
  /** Older payloads use this alias instead of numChars. */
  charsCount?: string | number;
  startTimeMs?: string | number;
  endTimeMs?: string | number;
}

interface SpotifyColorLine {
  startTimeMs?: string | number;
  words?: string;
  syllables?: SpotifySyllable[];
}

/**
 * Preserve Spotify's syllable timings when the track has them. Each syllable
 * only carries `numChars`, so it is sliced out of the line text and written as
 * enhanced-LRC word tags. The renderer then animates real sung units instead
 * of a character-weighted estimate.
 */
function spotifySyllablesToLrc(line: SpotifyColorLine): string | null {
  const text = line.words ?? "";
  if (!text.trim()) return null;

  const syllables = line.syllables ?? [];
  if (syllables.length < 2) return null;

  // Spotify counts Unicode code points, not UTF-16 units; Array.from keeps
  // emoji and other astral characters in one piece.
  const glyphs = Array.from(text);
  const parts: string[] = [];
  let cursor = 0;
  for (const syllable of syllables) {
    const count = Number(syllable.numChars ?? syllable.charsCount ?? 0);
    const startMs = Number(syllable.startTimeMs ?? Number.NaN);
    if (!Number.isInteger(count) || count <= 0 || !Number.isFinite(startMs)) {
      return null;
    }
    if (cursor + count > glyphs.length) return null;
    const chunk = glyphs.slice(cursor, cursor + count).join("");
    if (chunk.length > 0) {
      parts.push(`<${formatLrcTime(startMs / 1000)}>${chunk}`);
    }
    cursor += count;
  }

  // A partial syllable map would shift every following unit, so only trust a
  // map that covers the whole line.
  if (cursor !== glyphs.length) return null;

  const lineMs = Number(line.startTimeMs ?? 0);
  const safe = Number.isFinite(lineMs) ? Math.max(0, lineMs) : 0;
  return `[${formatLrcTime(safe / 1000)}]${parts.join("")}`;
}

function spotifyToLrc(lines: SpotifyColorLine[]): string | null {
  const converted = lines
    .map((line) => {
      const syllableLrc = spotifySyllablesToLrc(line);
      if (syllableLrc) return syllableLrc;

      const text = (line.words ?? "").trim();
      const ms = Number(line.startTimeMs ?? Number.NaN);
      // Keep timestamped empty lines: Spotify uses them as explicit
      // instrumental markers, and the player turns them into pause dots.
      if (!text && !Number.isFinite(ms)) return null;
      const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
      return `[${formatLrcTime(safe / 1000)}]${text ? ` ${text}` : ""}`;
    })
    .filter((line): line is string => Boolean(line));
  return converted.length > 0 ? converted.join("\n") : null;
}

interface SpotifyTokenResult {
  token: string | null;
  status: number | null;
  message?: string;
}

function spotifyAccessToken(
  spDc: string,
  spKey: string,
  force = false,
): Promise<SpotifyTokenResult> {
  // Token is captured by a hidden BrowserWindow: the plain HTTP endpoint is
  // protected by Cloudflare/TOTP and returns 403 for ordinary fetch calls.
  return spotifyAuth.getSpotifyAccessToken(
    { BrowserWindow, session },
    spDc,
    spKey,
    force,
  );
}

function spotifyCookieHeader(spDc: string, spKey: string): string {
  return spotifyAuth.cookieHeader(spDc, spKey);
}

function spotifyStatusMessage(status: number): string {
  switch (status) {
    case 401:
      return "401 Unauthorized — sp_dc/sp_key cookies are invalid or expired. Log in again.";
    case 403:
      return "403 Forbidden — expired cookie, region restriction, or Spotify Free account limit.";
    case 404:
      return "404 Not Found — Spotify has no lyrics for this track.";
    case 429:
      return "429 Too Many Requests — Spotify rate limit. Try again later.";
    default:
      return `Spotify request failed with HTTP ${status}`;
  }
}

const spotifyTrackIdCache = new Map<string, string>();
const spotifyTrackMissCache = new Map<string, number>();
const SPOTIFY_ID_CACHE_LIMIT = 500;
const SPOTIFY_MISS_TTL = 10 * 60 * 1000;
const SPOTIFY_ID_SETTING = "spotify_track_ids";
let spotifyIdCacheStore: LibraryStore | null = null;

function spotifyCacheKeyPart(value: string): string {
  return cleanTrackTitle(value)
    .title.toLocaleLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function spotifyTrackKey(title: string, artist: string): string {
  const cleaned = cleanTrackTitle(title, artist);
  return `${spotifyCacheKeyPart(cleaned.artist)}|${spotifyCacheKeyPart(cleaned.title)}`;
}

/**
 * `artist + title -> spotify id` is persisted in library.json. A track that was
 * resolved once never triggers another Spotify search, so rate limits cannot
 * break playback of an already-known track.
 */
function loadSpotifyIdCache(store: LibraryStore): void {
  if (spotifyIdCacheStore === store) return;
  spotifyIdCacheStore = store;
  spotifyTrackIdCache.clear();
  try {
    const raw = store.getSetting(SPOTIFY_ID_SETTING);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [key, value] of Object.entries(parsed)) {
      const [, title] = key.split("|");
      if (!title?.trim()) continue;
      if (typeof value === "string" && value.trim()) {
        spotifyTrackIdCache.set(key, value.trim());
      }
    }
  } catch (error) {
    console.warn("[lyrics] could not read Spotify id cache:", error);
  }
}

function persistSpotifyIdCache(store: LibraryStore): void {
  try {
    store.setSetting(SPOTIFY_ID_SETTING, JSON.stringify(Object.fromEntries(spotifyTrackIdCache)));
  } catch (error) {
    console.warn("[lyrics] could not persist Spotify id cache:", error);
  }
}

function cacheSpotifyTrackId(store: LibraryStore, key: string, trackId: string): void {
  loadSpotifyIdCache(store);
  if (spotifyTrackIdCache.size >= SPOTIFY_ID_CACHE_LIMIT) {
    const oldest = spotifyTrackIdCache.keys().next().value;
    if (oldest !== undefined) spotifyTrackIdCache.delete(oldest);
  }
  spotifyTrackIdCache.set(key, trackId);
  spotifyTrackMissCache.delete(key);
  persistSpotifyIdCache(store);
}

function cacheSpotifyMiss(key: string): void {
  if (spotifyTrackMissCache.size >= SPOTIFY_ID_CACHE_LIMIT) {
    const oldest = spotifyTrackMissCache.keys().next().value;
    if (oldest !== undefined) spotifyTrackMissCache.delete(oldest);
  }
  spotifyTrackMissCache.set(key, Date.now() + SPOTIFY_MISS_TTL);
}

interface SpotifySearchTrack {
  id?: string;
  name?: string;
  duration_ms?: number;
  artists?: Array<{ name?: string }>;
}

interface SpotifySearchResult {
  id: string | null;
  failed: boolean;
  status?: number;
}

async function spotifySearchTrackId(
  token: string,
  spDc: string,
  spKey: string,
  query: string,
  limit: number,
  durationMs: number,
): Promise<SpotifySearchResult> {
  const url = `https://api.spotify.com/v1/search?${new URLSearchParams({
    q: query,
    type: "track",
    limit: String(limit),
  })}`;
  let response: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Cookie: spotifyCookieHeader(spDc, spKey),
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      console.warn(
        `[lyrics] Spotify search failed for "${query}":`,
        error instanceof Error ? error.message : String(error),
      );
      return { id: null, failed: true };
    }

    if (response.status !== 429 || attempt > 0) break;

    const retryAfter = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
    const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 1_200;
    if (waitMs > 3_000) {
      // Long rate limits are handled by the web-player fallback instead of
      // freezing playback for the whole Retry-After window.
      console.warn(
        `[lyrics] Spotify 429 for "${query}" (retry-after ${retryAfter || "unknown"}s), using fallback`,
      );
      break;
    }
    console.warn(`[lyrics] Spotify 429 for "${query}", retrying in ${waitMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  if (!response?.ok) {
    const status = response?.status ?? null;
    console.warn(`[lyrics] Spotify search HTTP ${status ?? "network error"} for "${query}"`);
    return { id: null, failed: true, status: status ?? undefined };
  }

  const payload = (await response.json()) as {
    tracks?: { items?: SpotifySearchTrack[] };
  };
  const items = (payload.tracks?.items ?? []).filter(
    (item): item is SpotifySearchTrack & { id: string } => Boolean(item?.id),
  );
  if (items.length === 0) return { id: null, failed: false };

  const knownDuration = durationMs > 0;
  const scored = items.map((item) => ({
    item,
    diff:
      knownDuration && typeof item.duration_ms === "number"
        ? Math.abs(item.duration_ms - durationMs)
        : null,
  }));

  const within = scored.filter(({ diff }) => diff !== null && diff <= 10_000);
  if (within.length > 0) {
    within.sort((a, b) => (a.diff ?? 0) - (b.diff ?? 0));
    return { id: within[0].item.id, failed: false };
  }

  // Without a usable duration, trust the best search result.
  if (!knownDuration || scored.every(({ diff }) => diff === null)) {
    return { id: scored[0]?.item.id ?? null, failed: false };
  }

  return { id: null, failed: false };
}

function pickWebSpotifyTrackId(
  rows: spotifyAuth.SpotifyWebTrack[],
  track: TrackRecord,
): string | null {
  if (rows.length === 0) return null;
  const cleaned = cleanTrackTitle(track.title, track.artist);
  const artist = cleaned.artist || track.artist;
  const matching = rows.filter((row) =>
    tracksMatch(cleaned.title, artist, row.title, row.artist),
  );
  return (matching[0] ?? rows[0])?.id ?? null;
}

async function spotifyWebSearchTrackId(
  spDc: string,
  spKey: string,
  query: string,
  track: TrackRecord,
): Promise<string | null> {
  if (!spDc || !spKey) return null;
  try {
    const rows = await spotifyAuth.searchSpotifyTracksViaWeb(
      { BrowserWindow, session },
      spDc,
      spKey,
      query,
    );
    return pickWebSpotifyTrackId(rows, track);
  } catch (error) {
    console.warn(
      "[lyrics] Spotify web search failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

async function resolveSpotifyTrackId(
  token: string,
  spDc: string,
  spKey: string,
  track: TrackRecord,
  store: LibraryStore,
): Promise<string | null> {
  const direct = track.spotifyTrackId?.trim();
  if (direct) return direct;

  const key = spotifyTrackKey(track.title, track.artist);
  loadSpotifyIdCache(store);
  const cached = spotifyTrackIdCache.get(key);
  if (cached) return cached;
  const missUntil = spotifyTrackMissCache.get(key);
  if (missUntil && Date.now() < missUntil) return null;

  const cleaned = cleanTrackTitle(track.title, track.artist);
  const artist = cleaned.artist || track.artist;
  const exactQuery = `track:${cleaned.title} artist:${artist}`;
  const looseQuery = `${artist} ${cleaned.title}`;

  // Exact field search first, then the same query through the web player.
  // The public API can return 429 for web-player tokens while the web
  // player's own partner API keeps working.
  let result = await spotifySearchTrackId(
    token,
    spDc,
    spKey,
    exactQuery,
    3,
    track.durationMs,
  );
  let trackId = result.id;
  if (!trackId) {
    trackId = await spotifyWebSearchTrackId(spDc, spKey, exactQuery, track);
  }

  // Fallback to a loose free-text search.
  if (!trackId) {
    result = await spotifySearchTrackId(
      token,
      spDc,
      spKey,
      looseQuery,
      5,
      track.durationMs,
    );
    trackId = result.id;
    if (!trackId) {
      trackId = await spotifyWebSearchTrackId(spDc, spKey, looseQuery, track);
    }
  }

  if (trackId) {
    cacheSpotifyTrackId(store, key, trackId);
    console.info(`[lyrics] Spotify match: ${artist} — ${cleaned.title} -> ${trackId}`);
  } else {
    cacheSpotifyMiss(key);
    console.info(`[lyrics] Spotify match not found: ${artist} — ${cleaned.title}`);
  }
  return trackId;
}

async function fetchSpotify(
  track: TrackRecord,
  spDc: string,
  spKey: string,
  store: LibraryStore,
): Promise<string | null> {
  if (!spDc || !spKey) return null;
  const auth = await spotifyAccessToken(spDc, spKey);
  if (!auth.token) return null;
  const token = auth.token;

  try {
    const trackId = await resolveSpotifyTrackId(token, spDc, spKey, track, store);
    if (!trackId) return null;

    const lyricsResponse = await fetch(
      `https://spclient.wg.spotify.com/color-lyrics/v2/track/${trackId}?format=json&vocalRemoval=false&market=from_token`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Cookie: spotifyCookieHeader(spDc, spKey),
          "User-Agent": USER_AGENT,
          "app-platform": "WebPlayer",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(9_000),
      },
    );
    if (!lyricsResponse.ok) return null;
    const payload = (await lyricsResponse.json()) as {
      lyrics?: {
        syncType?: string;
        lines?: SpotifyColorLine[];
      };
    };
    const lines = payload.lyrics?.lines ?? [];
    if (payload.lyrics?.syncType === "UNSYNCED") {
      const plain = lines
        .map((line) => (line.words ?? "").trim())
        .filter(Boolean)
        .join("\n");
      return plain || null;
    }
    return spotifyToLrc(lines);
  } catch (error) {
    console.warn("[lyrics] Spotify failed:", error);
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Apple Music — free Lyrically proxy + iTunes Search                         */
/* ------------------------------------------------------------------------- */

/*
 * Apple's private amp-api needs a developer token *and* a media-user-token
 * from an Apple Music subscription. The developer token can be scraped from
 * the public web player, but the user token cannot be obtained for free, so
 * the direct route is not a free option. This provider instead uses the free
 * Lyrically proxy, which only receives the public iTunes catalog id.
 */

const APPLE_PROXY_URL = "https://lyrics.paxsenix.org/apple-music/lyrics";
const APPLE_ID_SETTING = "apple_track_ids";
const APPLE_ID_CACHE_LIMIT = 500;
const APPLE_MISS_TTL = 6 * 60 * 60 * 1000;
const APPLE_WEB_BROWSE = "https://music.apple.com/us/browse";
const APPLE_TOKEN_SETTING = "apple_developer_token";
const APPLE_TOKEN_MARGIN = 6 * 60 * 60 * 1000;
const APPLE_JWT_PATTERN =
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g;

const APPLE_VARIANT_PATTERN =
  /\b(?:remix|re-mix|live|instrumental|karaoke|cover|acoustic|demo|edit|mix|version|remaster(?:ed)?|sped\s*up|slowed|reverb|nightcore|8d|orchestral|piano|guitar|unplugged|a\s*cappella|deluxe|bonus|explicit|clean|radio|extended)\b/i;

/**
 * Only parenthetical/bracket groups and a trailing dash segment can carry a
 * version tag. Matching the whole title would reject legitimate songs such as
 * "Mix It Up".
 */
function appleHasVariant(title: string): boolean {
  const groups = title.matchAll(/[([{]([^)\]}]+)[)\]}]|(?:^|\s)-\s*([^-]+)$/g);
  for (const group of groups) {
    const tag = group[1] ?? group[2] ?? "";
    if (APPLE_VARIANT_PATTERN.test(tag)) return true;
  }
  return false;
}

/**
 * Search engines index the base song name, not the producer credit or the
 * remix suffix. Strip those from the query only; matching still uses the full
 * cleaned title so a wrong version cannot slip through.
 */
function appleQueryTitle(title: string): string {
  const stripped = title
    .replace(/\s*[([{]\s*prod\.?\s*(?:by\s+)?[^)\]}]*[)\]}]/gi, " ")
    .replace(/\s*[-–]\s*prod\.?\s*(?:by\s+)?.*$/i, " ")
    .replace(
      /\s*[([{][^)\]}]*\b(?:remix|sped\s*up|speed\s*up|slowed|reverb|nightcore|hardstyle)\b[^)\]}]*[)\]}]/gi,
      " ",
    )
    .replace(
      /\s*[-–]\s*[^-–]*\b(?:remix|sped\s*up|speed\s*up|slowed|reverb|nightcore|hardstyle)\b.*$/i,
      " ",
    )
    .replace(/\s{2,}/g, " ")
    .trim();
  return stripped || title;
}

interface AppleSearchTrack {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  kind?: string;
}

interface AppleLyricsResponse {
  elrc?: string;
  lrc?: string;
  ttmlContent?: string;
  content?: string;
  syncType?: string;
  provider?: string;
}

const appleTrackIdCache = new Map<string, string>();
const appleTrackMissCache = new Map<string, number>();
let appleIdCacheStore: LibraryStore | null = null;

function appleCacheKeyPart(value: string): string {
  return normalizeForMatch(value) || value.trim().toLowerCase();
}

function appleTrackKey(title: string, artist: string): string {
  return `${appleCacheKeyPart(artist)}|${appleCacheKeyPart(title)}`;
}

function loadAppleIdCache(store: LibraryStore): void {
  if (appleIdCacheStore === store) return;
  appleIdCacheStore = store;
  appleTrackIdCache.clear();
  const raw = store.getSetting(APPLE_ID_SETTING);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim()) {
        appleTrackIdCache.set(key, value.trim());
      }
    }
  } catch (error) {
    console.warn("[lyrics] could not read Apple id cache:", error);
  }
}

function persistAppleIdCache(store: LibraryStore): void {
  try {
    store.setSetting(
      APPLE_ID_SETTING,
      JSON.stringify(Object.fromEntries(appleTrackIdCache)),
    );
  } catch (error) {
    console.warn("[lyrics] could not persist Apple id cache:", error);
  }
}

function cacheAppleTrackId(
  store: LibraryStore,
  key: string,
  trackId: string,
): void {
  loadAppleIdCache(store);
  if (appleTrackIdCache.size >= APPLE_ID_CACHE_LIMIT) {
    const oldest = appleTrackIdCache.keys().next().value;
    if (oldest !== undefined) appleTrackIdCache.delete(oldest);
  }
  appleTrackIdCache.set(key, trackId);
  appleTrackMissCache.delete(key);
  persistAppleIdCache(store);
}

function cacheAppleMiss(key: string): void {
  if (appleTrackMissCache.size >= APPLE_ID_CACHE_LIMIT) {
    const oldest = appleTrackMissCache.keys().next().value;
    if (oldest !== undefined) appleTrackMissCache.delete(oldest);
  }
  appleTrackMissCache.set(key, Date.now() + APPLE_MISS_TTL);
}

async function appleSearchTracks(query: string): Promise<AppleSearchTrack[]> {
  const url = `https://itunes.apple.com/search?${new URLSearchParams({
    term: query,
    entity: "song",
    limit: "25",
    country: "US",
  })}`;
  try {
    const response = await net.fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      console.warn(`[lyrics] iTunes search HTTP ${response.status}`);
      return [];
    }
    const payload = (await response.json()) as {
      results?: AppleSearchTrack[];
    };
    return Array.isArray(payload.results) ? payload.results : [];
  } catch (error) {
    console.warn(
      "[lyrics] iTunes search failed:",
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}

/* ------------------------------------------------------------------------- */
/* Apple catalog search fallback (amp-api, public web-player token)           */
/* ------------------------------------------------------------------------- */

/*
 * The free iTunes Search API misses a lot of non-Latin catalogue entries. The
 * web player itself talks to amp-api with a long-lived developer token baked
 * into its public JS bundle. That token needs no Apple Developer account and
 * no subscription; it only authorizes catalogue metadata, which is exactly
 * what we need here. Lyrics still come from the free Lyrically proxy.
 */

function decodeJwtExpiry(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const json = Buffer.from(
      payload.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    const parsed = JSON.parse(json) as { exp?: number; iss?: string };
    if (typeof parsed.exp !== "number") return null;
    return parsed.exp * 1000;
  } catch {
    return null;
  }
}

function decodeJwtIssuer(token: string): string | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const json = Buffer.from(
      payload.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    const parsed = JSON.parse(json) as { iss?: string };
    return typeof parsed.iss === "string" ? parsed.iss : null;
  } catch {
    return null;
  }
}

function cachedAppleToken(store: LibraryStore): string | null {
  const raw = store.getSetting(APPLE_TOKEN_SETTING);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { token?: string; expiresAt?: number };
    if (
      typeof parsed.token === "string" &&
      typeof parsed.expiresAt === "number" &&
      parsed.expiresAt > Date.now() + APPLE_TOKEN_MARGIN
    ) {
      return parsed.token;
    }
  } catch {
    // Corrupt cache; fall through to a fresh scrape.
  }
  return null;
}

function storeAppleToken(
  store: LibraryStore,
  token: string,
  expiresAt: number,
): void {
  try {
    store.setSetting(
      APPLE_TOKEN_SETTING,
      JSON.stringify({ token, expiresAt }),
    );
  } catch (error) {
    console.warn("[lyrics] could not persist Apple token:", error);
  }
}

async function scrapeAppleDeveloperToken(
  store: LibraryStore,
): Promise<string | null> {
  const cached = cachedAppleToken(store);
  if (cached) return cached;

  try {
    const page = await net.fetch(APPLE_WEB_BROWSE, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!page.ok) {
      console.warn(`[lyrics] Apple web page HTTP ${page.status}`);
      return null;
    }
    const html = await page.text();
    const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((src) => src.includes("/assets/"))
      .slice(0, 4);

    for (const src of scripts) {
      const url = src.startsWith("http") ? src : `https://music.apple.com${src}`;
      try {
        const asset = await net.fetch(url, {
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "text/javascript",
          },
          signal: AbortSignal.timeout(20_000),
        });
        if (!asset.ok) continue;
        const js = await asset.text();
        const tokens = [...new Set(js.match(APPLE_JWT_PATTERN) ?? [])];
        const valid = tokens
          .map((token) => ({
            token,
            expiresAt: decodeJwtExpiry(token),
            issuer: decodeJwtIssuer(token),
          }))
          .filter(
            (item): item is { token: string; expiresAt: number; issuer: string | null } =>
              item.expiresAt !== null &&
              item.expiresAt > Date.now() + APPLE_TOKEN_MARGIN,
          )
          .sort((a, b) => {
            const preferred =
              Number(b.issuer === "AMPWebPlay") -
              Number(a.issuer === "AMPWebPlay");
            return preferred || b.expiresAt - a.expiresAt;
          });

        if (valid[0]) {
          storeAppleToken(store, valid[0].token, valid[0].expiresAt);
          console.info(
            `[lyrics] Apple token refreshed, valid until ${new Date(valid[0].expiresAt).toISOString()}`,
          );
          return valid[0].token;
        }
      } catch (error) {
        console.warn(
          `[lyrics] Apple asset failed (${url}):`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  } catch (error) {
    console.warn(
      "[lyrics] Apple token scrape failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
  return null;
}

interface AppleAmpSong {
  id?: string;
  attributes?: {
    name?: string;
    artistName?: string;
    albumName?: string;
    durationInMillis?: number;
  };
}

async function appleAmpSearchOnce(
  query: string,
  token: string,
): Promise<{ status: number; tracks: AppleSearchTrack[] }> {
  const url = `https://amp-api.music.apple.com/v1/catalog/us/search?${new URLSearchParams({
    term: query,
    types: "songs",
    limit: "10",
  })}`;
  try {
    const response = await net.fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://music.apple.com",
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return { status: response.status, tracks: [] };
    const payload = (await response.json()) as {
      results?: { songs?: { data?: AppleAmpSong[] } };
    };
    const rows = payload.results?.songs?.data ?? [];
    return {
      status: response.status,
      tracks: rows
        .filter((row) => row.id)
        .map((row) => ({
          trackId: Number(row.id),
          trackName: row.attributes?.name,
          artistName: row.attributes?.artistName,
          collectionName: row.attributes?.albumName,
          trackTimeMillis: row.attributes?.durationInMillis,
          kind: "song",
        })),
    };
  } catch (error) {
    console.warn(
      "[lyrics] Apple amp search failed:",
      error instanceof Error ? error.message : String(error),
    );
    return { status: 0, tracks: [] };
  }
}

async function appleAmpSearchTracks(
  query: string,
  store: LibraryStore,
): Promise<AppleSearchTrack[]> {
  let token = await scrapeAppleDeveloperToken(store);
  if (!token) return [];

  let attempt = await appleAmpSearchOnce(query, token);
  if (attempt.status === 401 || attempt.status === 403) {
    // The cached token was revoked or rotated; drop it and scrape once more.
    try {
      store.setSetting(APPLE_TOKEN_SETTING, "");
    } catch {
      // Ignore; the scrape below overwrites the value anyway.
    }
    token = await scrapeAppleDeveloperToken(store);
    if (!token) return [];
    attempt = await appleAmpSearchOnce(query, token);
  }
  if (attempt.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    attempt = await appleAmpSearchOnce(query, token);
  }
  if (attempt.status !== 200) {
    console.warn(`[lyrics] Apple amp search HTTP ${attempt.status}`);
  }
  return attempt.tracks;
}

/**
 * iTunes Search returns covers and remasters next to the album version. Match
 * the cleaned title, the artist and (when known) the duration, and reject
 * version-tagged results unless the local track itself carries that tag.
 */
function selectAppleTrack(
  candidates: AppleSearchTrack[],
  track: TrackRecord,
): AppleSearchTrack | null {
  const cleaned = cleanTrackTitle(track.title, track.artist);
  const wantedTitle = normalizeForMatch(cleaned.title || track.title);
  const wantedArtist = cleaned.artist || track.artist;
  if (!wantedTitle) return null;

  const originalHasVariant = appleHasVariant(track.title);
  let best: { track: AppleSearchTrack; score: number } | null = null;

  for (const candidate of candidates) {
    if (!candidate?.trackId || candidate.kind !== "song") continue;
    const rawTitle = candidate.trackName ?? "";
    if (!rawTitle) continue;
    if (!originalHasVariant && appleHasVariant(rawTitle)) continue;

    const title = normalizeForMatch(rawTitle);
    if (!title) continue;
    const exactTitle = title === wantedTitle;
    if (
      !exactTitle &&
      !title.includes(wantedTitle) &&
      !wantedTitle.includes(title)
    ) {
      continue;
    }

    const rawArtist = candidate.artistName ?? "";
    const artist = normalizeForMatch(rawArtist);
    const artistOk =
      !wantedArtist ||
      !artist ||
      areArtistsMatching(wantedArtist, rawArtist) ||
      artist.includes(normalizeForMatch(wantedArtist)) ||
      normalizeForMatch(wantedArtist).includes(artist);
    if (!artistOk) continue;

    const durationDiff =
      track.durationMs > 0 && typeof candidate.trackTimeMillis === "number"
        ? Math.abs(candidate.trackTimeMillis - track.durationMs)
        : null;
    if (durationDiff !== null && durationDiff > 15_000) continue;

    const score =
      (exactTitle ? 0 : 100) +
      (durationDiff === null ? 5 : durationDiff / 1_000);
    if (!best || score < best.score) best = { track: candidate, score };
  }

  return best?.track ?? null;
}

async function resolveAppleTrackId(
  track: TrackRecord,
  store: LibraryStore,
): Promise<string | null> {
  const key = appleTrackKey(track.title, track.artist);
  loadAppleIdCache(store);
  const cached = appleTrackIdCache.get(key);
  if (cached) return cached;
  const missUntil = appleTrackMissCache.get(key);
  if (missUntil && Date.now() < missUntil) return null;

  const cleaned = cleanTrackTitle(track.title, track.artist);
  const artist = cleaned.artist || track.artist;
  const title = appleQueryTitle(cleaned.title || track.title);
  const queries = [
    [artist, title].filter(Boolean).join(" ").trim(),
    [title, artist].filter(Boolean).join(" ").trim(),
  ].filter(Boolean);

  // The web player's catalogue search is the better index: it handles
  // non-Latin titles and local storefronts, while iTunes Search is US-only.
  for (const query of queries) {
    const candidates = await appleAmpSearchTracks(query, store);
    const match = selectAppleTrack(candidates, track);
    if (match?.trackId) {
      const id = String(match.trackId);
      cacheAppleTrackId(store, key, id);
      console.info(
        `[lyrics] Apple match: ${artist} — ${title} -> ${id} (${match.trackName ?? "?"})`,
      );
      return id;
    }
  }

  // Fallback for the rare case when the web-player token cannot be scraped.
  for (const query of queries) {
    const candidates = await appleSearchTracks(query);
    const match = selectAppleTrack(candidates, track);
    if (match?.trackId) {
      const id = String(match.trackId);
      cacheAppleTrackId(store, key, id);
      console.info(
        `[lyrics] Apple match (iTunes): ${artist} — ${title} -> ${id} (${match.trackName ?? "?"})`,
      );
      return id;
    }
  }

  cacheAppleMiss(key);
  console.info(`[lyrics] Apple match not found: ${artist} — ${title}`);
  return null;
}

function parseAppleTimecode(value: string | undefined): number | null {
  if (!value) return null;
  const parts = value.trim().split(":");
  if (parts.length === 0 || parts.length > 3) return null;
  const secondsPart = parts[parts.length - 1].replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(secondsPart)) return null;
  const seconds = Number.parseFloat(secondsPart);
  if (!Number.isFinite(seconds)) return null;
  const minutes =
    parts.length >= 2 ? Number.parseInt(parts[parts.length - 2], 10) : 0;
  const hours = parts.length === 3 ? Number.parseInt(parts[0], 10) : 0;
  if (!Number.isFinite(minutes) || !Number.isFinite(hours)) return null;
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

function decodeXmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1]?.toLowerCase() === "x";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return entity;
      try {
        return String.fromCodePoint(code);
      } catch {
        return entity;
      }
    }
    return named[body.toLowerCase()] ?? entity;
  });
}

function formatAppleLrcTime(ms: number): string {
  const safe = Math.max(0, ms);
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = Math.floor(safe % 1000);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function appleAttr(attrs: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}="([^"]*)"`, "i").exec(
    attrs,
  );
  return match?.[1];
}

/**
 * Minimal Apple TTML -> enhanced LRC conversion, used when the proxy returns
 * raw TTML instead of its pre-built ELRC. Background spans are skipped for
 * now; the renderer has no background-vocal lane yet.
 */
function appleTtmlToLrc(ttml: string): string | null {
  if (!ttml.includes("<tt")) return null;
  const plain = /itunes:timing="None"/i.test(ttml);
  const paragraphs = [
    ...ttml.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi),
  ];
  if (paragraphs.length === 0) return null;

  const output: string[] = [];
  for (const [, attrs, rawContent] of paragraphs) {
    const begin = parseAppleTimecode(appleAttr(attrs, "begin"));
    const content = rawContent.replace(
      /<span\b[^>]*\bttm:role="x-bg"[^>]*>[\s\S]*?<\/span>/gi,
      "",
    );
    const text = decodeXmlEntities(content.replace(/<[^>]*>/g, ""))
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    if (plain || begin === null) {
      output.push(text);
      continue;
    }

    const spans: Array<{ time: number; text: string }> = [];
    for (const span of content.matchAll(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi)) {
      const spanBegin = parseAppleTimecode(appleAttr(span[1], "begin"));
      const spanText = decodeXmlEntities(span[2].replace(/<[^>]*>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (spanBegin !== null && spanText) {
        spans.push({ time: spanBegin, text: spanText });
      }
    }

    if (spans.length === 0) {
      output.push(`[${formatAppleLrcTime(begin)}]${text}`);
      continue;
    }

    let line = `[${formatAppleLrcTime(begin)}]`;
    let cursor = 0;
    for (const span of spans) {
      const index = text.indexOf(span.text, cursor);
      if (index < 0) continue;
      line += text.slice(cursor, index);
      line += `<${formatAppleLrcTime(span.time)}>${span.text}`;
      cursor = index + span.text.length;
    }
    line += text.slice(cursor);
    output.push(line);
  }

  return output.length > 0 ? output.join("\n") : null;
}

async function fetchAppleLyricsById(id: string): Promise<string | null> {
  const url = `${APPLE_PROXY_URL}?${new URLSearchParams({ id, v: "2" })}`;
  let response: Response | null = null;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      response = await net.fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status !== 429 && response.status < 500) break;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
    }
  } catch (error) {
    console.warn(
      "[lyrics] Apple proxy failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
  if (!response || !response.ok) {
    console.warn(`[lyrics] Apple proxy HTTP ${response?.status ?? "?"}`);
    return null;
  }

  const body = (await response.text()).replace(/^\uFEFF/, "").trim();
  if (!body) return null;

  if (body.startsWith("<")) return appleTtmlToLrc(body);

  let payload: AppleLyricsResponse;
  try {
    payload = JSON.parse(body) as AppleLyricsResponse;
  } catch {
    return body.includes("<tt") ? appleTtmlToLrc(body) : null;
  }

  const ttml = payload.ttmlContent ?? payload.content;
  const content =
    payload.elrc?.trim() ||
    payload.lrc?.trim() ||
    (ttml ? appleTtmlToLrc(ttml) : null);
  return content?.trim() || null;
}

async function fetchApple(
  track: TrackRecord,
  store: LibraryStore,
): Promise<string | null> {
  try {
    const id = await resolveAppleTrackId(track, store);
    if (!id) return null;
    return await fetchAppleLyricsById(id);
  } catch (error) {
    console.warn("[lyrics] Apple failed:", error);
    return null;
  }
}

const SPOTIFY_TRACK_PAGE = "https://open.spotify.com/track";
const SPOTIFY_TRACK_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

/**
 * Public Spotify track URL for the share menu. A track id stored in the
 * library wins immediately; otherwise reuse the same cached search chain as
 * the Spotify lyrics provider so the menu can link tracks that only have a
 * title and artist.
 */
export async function resolveSpotifyTrackUrl(
  store: LibraryStore,
  track: TrackRecord,
): Promise<string | null> {
  const direct = track.spotifyTrackId?.trim();
  if (direct && SPOTIFY_TRACK_ID_PATTERN.test(direct)) {
    return `${SPOTIFY_TRACK_PAGE}/${direct}`;
  }

  const spDc = store.getSetting("spotify_sp_dc")?.trim() ?? "";
  const spKey = store.getSetting("spotify_sp_key")?.trim() ?? "";
  if (!spDc || !spKey) return null;

  try {
    const auth = await spotifyAccessToken(spDc, spKey);
    if (!auth.token) return null;
    const searchTrack = direct
      ? { ...track, spotifyTrackId: null }
      : track;
    const trackId = await resolveSpotifyTrackId(
      auth.token,
      spDc,
      spKey,
      searchTrack,
      store,
    );
    return trackId ? `${SPOTIFY_TRACK_PAGE}/${trackId}` : null;
  } catch (error) {
    console.warn(
      "[links] Spotify lookup failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

/** Public Genius song page for the share menu. No lyrics HTML is fetched. */
export async function resolveGeniusTrackUrl(
  track: TrackRecord,
): Promise<string | null> {
  try {
    const songs = await geniusSearchCandidates(track);
    const song = selectGeniusSong(songs, track.title, track.artist);
    return song ? geniusSongUrl(song) : null;
  } catch (error) {
    console.warn(
      "[links] Genius lookup failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Musixmatch — autonomous app-mobile client (Spicetify-compatible)           */
/* ------------------------------------------------------------------------- */

const MUSIXMATCH_BASE = "https://apic-appmobile.musixmatch.com/ws/1.1";
const MUSIXMATCH_APP_ID = "mac-ios-v2.0";
const MUSIXMATCH_HEADERS: Record<string, string> = {
  Host: "apic-appmobile.musixmatch.com",
  "X-Cookie": "x-mxm-token-guid=",
  "x-mxm-app-version": "10.1.1",
  "X-User-Agent":
    "Musixmatch/2025120901 CFNetwork/3860.300.31 Darwin/25.2.0",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "keep-alive",
  Accept: "application/json",
};

let cachedMusixmatchToken: string | null = null;

async function musixmatchUserToken(force = false): Promise<string | null> {
  if (!force && cachedMusixmatchToken) return cachedMusixmatchToken;
  try {
    const response = await fetch(
      `${MUSIXMATCH_BASE}/token.get?app_id=${MUSIXMATCH_APP_ID}`,
      { headers: MUSIXMATCH_HEADERS, signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) {
      console.warn("[lyrics] Musixmatch token HTTP", response.status);
      return null;
    }
    const payload = (await response.json()) as {
      message?: {
        header?: { status_code?: number; hint?: string };
        body?: { user_token?: string };
      };
    };
    const token = payload.message?.body?.user_token?.trim();
    if (!token) {
      const header = payload.message?.header;
      console.warn(
        "[lyrics] Musixmatch token unavailable",
        header?.status_code ?? "unknown",
        header?.hint ?? "",
      );
      return null;
    }
    cachedMusixmatchToken = token;
    return token;
  } catch (error) {
    console.warn("[lyrics] Musixmatch token failed:", error);
    return null;
  }
}

function formatLrcTime(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const minutes = Math.floor(safe / 60);
  const seconds = Math.floor(safe % 60);
  const centis = Math.floor((safe * 100) % 100);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

interface MusixmatchAttempt {
  content: string | null;
  status: number | null;
  code: number | null;
  message?: string;
  wordLevel?: boolean;
}

interface MusixmatchSubtitleBody {
  text?: string;
  time?: { total?: number };
}

interface MusixmatchRichsyncLine {
  ts?: number;
  te?: number;
  l?: Array<{ c?: string; o?: number }>;
}

interface MusixmatchMacroCall {
  message?: {
    header?: { status_code?: number };
    body?: {
      track?: {
        track_name?: string;
        artist_name?: string;
        instrumental?: number;
        has_subtitles?: number;
        has_richsync?: number;
      };
      subtitle?: { subtitle_body?: string };
      subtitle_list?: Array<{
        subtitle?: { subtitle_body?: string };
        // App-mobile returns the body directly on the list item.
        subtitle_body?: string;
      }>;
      richsync?: { richsync_body?: string };
    };
  };
}

function musixmatchSubtitleToLrc(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as MusixmatchSubtitleBody[];
    if (!Array.isArray(parsed)) return null;
    const lines = parsed
      .filter((line) => typeof line?.time?.total === "number")
      .map((line) => `[${formatLrcTime(line.time?.total ?? 0)}]${(line.text ?? "").trim()}`);
    return lines.length > 0 ? lines.join("\n") : null;
  } catch {
    return null;
  }
}

/**
 * Richsync carries per-word offsets. Convert it to enhanced LRC so the
 * renderer's karaoke sweep uses the real word timings.
 */
function musixmatchRichsyncToLrc(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as MusixmatchRichsyncLine[];
    if (!Array.isArray(parsed)) return null;
    const lines: string[] = [];
    for (const line of parsed) {
      const start = Number(line.ts ?? 0);
      const words = (line.l ?? []).filter((word) => word && typeof word.c === "string");
      if (words.length === 0) {
        // Keep instrumental richsync lines as explicit pause markers.
        if (Number.isFinite(start) && start >= 0) {
          lines.push(`[${formatLrcTime(start)}]`);
        }
        continue;
      }
      const tags = words
        .map((word) => {
          const absolute = start + Number(word.o ?? 0);
          return `<${formatLrcTime(absolute)}>${word.c ?? ""}`;
        })
        .join("");
      lines.push(`[${formatLrcTime(start)}]${tags}`);
    }
    return lines.length > 0 ? lines.join("\n") : null;
  } catch {
    return null;
  }
}

async function musixmatchSubtitle(
  track: TrackRecord,
  token: string,
): Promise<MusixmatchAttempt> {
  const cleaned = cleanTrackTitle(track.title, track.artist);
  const duration = trackDurationSeconds(track);
  const query = new URLSearchParams({
    format: "json",
    namespace: "lyrics_richsynched",
    subtitle_format: "mxm",
    app_id: MUSIXMATCH_APP_ID,
    q_track: cleaned.title,
    q_artist: cleaned.artist || track.artist,
    q_artists: cleaned.artist || track.artist,
    q_album: track.album,
    q_duration: String(duration ?? ""),
    f_subtitle_length: String(duration ?? ""),
    usertoken: token,
    optional_calls: "track.richsync",
    richsync_compact_type: "words",
  });

  try {
    const response = await fetch(
      `${MUSIXMATCH_BASE}/macro.subtitles.get?${query.toString()}`,
      { headers: MUSIXMATCH_HEADERS, signal: AbortSignal.timeout(12_000) },
    );
    if (!response.ok) {
      return {
        content: null,
        status: response.status,
        code: response.status,
        message: response.status === 401 ? "401 Unauthorized — token expired." : undefined,
      };
    }

    const payload = (await response.json()) as {
      message?: {
        header?: { status_code?: number };
        body?: {
          macro_calls?: Record<string, MusixmatchMacroCall>;
          macro_result?: {
            subtitles?: {
              subtitle_list?: Array<{
                subtitle?: { subtitle_body?: string };
                subtitle_body?: string;
              }>;
            };
          };
        };
      };
    };
    const code = payload.message?.header?.status_code ?? null;
    if (code === 401) {
      return { content: null, status: 401, code, message: "401 Unauthorized — token expired." };
    }

    const macro = payload.message?.body?.macro_calls ?? {};
    const matched = macro["matcher.track.get"]?.message?.body?.track;
    const subtitlesCall = macro["track.subtitles.get"]?.message?.body;
    const list =
      subtitlesCall?.subtitle_list ??
      payload.message?.body?.macro_result?.subtitles?.subtitle_list;
    const firstSubtitle = list?.[0];
    const subtitleBody =
      firstSubtitle?.subtitle?.subtitle_body?.trim() ||
      firstSubtitle?.subtitle_body?.trim() ||
      subtitlesCall?.subtitle?.subtitle_body?.trim() ||
      "";
    const richBody =
      macro["track.richsync.get"]?.message?.body?.richsync?.richsync_body?.trim() || "";

    if (matched?.track_name || matched?.artist_name) {
      const expectedTitle = cleaned.title || track.title;
      const expectedArtist = cleaned.artist || track.artist;
      if (
        !tracksMatch(
          expectedTitle,
          expectedArtist,
          matched.track_name ?? "",
          matched.artist_name ?? "",
        )
      ) {
        return {
          content: null,
          status: 404,
          code,
          message: `Musixmatch matched a different track (${matched.artist_name ?? "?"} — ${matched.track_name ?? "?"}).`,
        };
      }
    }

    if (matched?.instrumental) {
      return { content: null, status: 200, code, message: "Instrumental track" };
    }

    const richLrc = richBody ? musixmatchRichsyncToLrc(richBody) : null;
    if (richLrc) {
      return { content: richLrc, status: response.status, code, wordLevel: true };
    }

    const subtitleLrc = subtitleBody ? musixmatchSubtitleToLrc(subtitleBody) : null;
    if (subtitleLrc) {
      return { content: subtitleLrc, status: response.status, code, wordLevel: false };
    }

    return {
      content: null,
      status: 404,
      code,
      message:
        code === 200
          ? "Musixmatch has no subtitle for this track."
          : `Musixmatch returned status code ${code ?? "unknown"}.`,
    };
  } catch (error) {
    return {
      content: null,
      status: null,
      code: null,
      message: `Network error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export interface MusixmatchFetchResult {
  content: string | null;
  instrumental: boolean;
  status: number | null;
  code: number | null;
  message?: string;
  wordLevel?: boolean;
}

async function fetchMusixmatch(
  track: TrackRecord,
  store?: LibraryStore,
): Promise<MusixmatchFetchResult> {
  const storedToken =
    store?.getSetting("musixmatch_user_token")?.trim() ||
    store?.getSetting("musixmatch_token")?.trim() ||
    store?.getSetting("musixmatch_api_key")?.trim() ||
    process.env.MUSIXMATCH_API_KEY?.trim() ||
    null;
  let token = cachedMusixmatchToken || storedToken || (await musixmatchUserToken());
  if (!token) {
    return {
      content: null,
      instrumental: false,
      status: null,
      code: null,
      message: "Could not obtain an anonymous Musixmatch token.",
    };
  }

  let attempt = await musixmatchSubtitle(track, token);

  // Expired token: drop the cache, fetch a fresh one, retry exactly once.
  if (attempt.code === 401 || attempt.status === 401) {
    cachedMusixmatchToken = null;
    const refreshed = await musixmatchUserToken(true);
    if (refreshed) {
      token = refreshed;
      attempt = await musixmatchSubtitle(track, token);
    }
  }

  if (attempt.content) {
    cachedMusixmatchToken = token;
    try {
      store?.setSetting("musixmatch_user_token", token);
    } catch {
      // cache persistence is best-effort
    }
  }

  return {
    content: attempt.content,
    instrumental: attempt.message === "Instrumental track",
    status: attempt.status,
    code: attempt.code,
    message: attempt.message,
    wordLevel: attempt.wordLevel,
  };
}

/** Exposed for diagnostics: returns the anonymous token (or null). */
export function musixmatchTokenForTest(): Promise<string | null> {
  return musixmatchUserToken();
}

/* ------------------------------------------------------------------------- */
/* Genius — public web search, plain text only                                */
/* ------------------------------------------------------------------------- */

const GENIUS_ORIGIN = "https://genius.com";
const GENIUS_TIMEOUT_MS = 10_000;
const GENIUS_SEARCH_HEADERS: Record<string, string> = {
  "User-Agent": USER_AGENT,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${GENIUS_ORIGIN}/`,
  "X-Requested-With": "XMLHttpRequest",
};
const GENIUS_PAGE_HEADERS: Record<string, string> = {
  "User-Agent": USER_AGENT,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${GENIUS_ORIGIN}/`,
};

interface GeniusSong {
  _type?: string;
  title?: string;
  title_with_featured?: string;
  url?: string;
  path?: string;
  artist_names?: string;
  primary_artist?: { name?: string };
}

interface GeniusSearchPayload {
  response?: {
    sections?: Array<{
      type?: string;
      hits?: Array<{ type?: string; result?: GeniusSong }>;
    }>;
  };
}

/**
 * Genius publishes translations under accounts such as "Genius English
 * Translations" and localized variants. Those pages are never the requested
 * lyrics, even when the title looks identical.
 */
function isGeniusTranslationArtist(artist: string): boolean {
  return /\bgenius\b[\s\S]*(?:translations?|tradu[cç][oõ]es|traducciones|traductions?|traduzion[ei]|übersetzungen?|çeviriler?|переводы?)/i.test(
    artist,
  );
}

function geniusSongArtist(song: GeniusSong): string {
  return (song.primary_artist?.name ?? song.artist_names ?? "").trim();
}

/** Remove trailing parenthetical aliases such as "Artist (Legal Name)". */
function stripTrailingGroups(value: string): string {
  let result = value.trim();
  for (;;) {
    const next = result
      .replace(/\s*[([{][^)\]}]*[)\]}]?\s*$/, "")
      .trim();
    if (!next || next === result) return result;
    result = next;
  }
}

const GENIUS_TITLE_VARIANT =
  /\b(?:remix|re-mix|live|instrumental|karaoke|cover|acoustic|demo|edit|mix|version|remaster(?:ed)?|sped\s*up|slowed|reverb|nightcore|8d|orchestral|piano|guitar|unplugged|a\s*cappella|part|pt|translation|transliteration|romanized|deluxe|bonus|explicit|clean|radio|extended)\b/i;

/** True when the strings use at least one different writing system. */
function hasAlternativeScript(alias: string, expected: string): boolean {
  const mask = (value: string): number => {
    let result = 0;
    if (/\p{Script=Latin}/u.test(value)) result |= 1;
    if (/\p{Script=Cyrillic}/u.test(value)) result |= 2;
    if (/\p{Script=Greek}/u.test(value)) result |= 4;
    if (/\p{Script=Arabic}/u.test(value)) result |= 8;
    if (/\p{Script=Hebrew}/u.test(value)) result |= 16;
    if (/\p{Script=Han}/u.test(value)) result |= 32;
    if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(value)) result |= 64;
    if (/\p{Script=Hangul}/u.test(value)) result |= 128;
    return result;
  };
  const aliasMask = mask(alias);
  return (aliasMask & ~mask(expected)) !== 0;
}

/**
 * Exact cleaned-title match. A trailing parenthetical is accepted only as an
 * alternate-language title ("в ад (to hell)") and never as a version tag
 * ("Song (Remix)"). That keeps translated titles usable without relaxing the
 * match to live/remix/cover uploads.
 */
function geniusTitleMatches(expected: string, rawTitle: string): boolean {
  const candidate = cleanTrackTitle(rawTitle).title || rawTitle;
  if (normalizeForMatch(candidate) === expected) return true;

  const parenthetical = /^(.*\S)\s*[([{]([^)\]}]+)[)\]}]\s*$/.exec(rawTitle);
  if (!parenthetical) return false;
  if (GENIUS_TITLE_VARIANT.test(parenthetical[2])) return false;
  const base = cleanTrackTitle(parenthetical[1]).title || parenthetical[1];
  if (normalizeForMatch(base) !== expected) return false;
  return hasAlternativeScript(parenthetical[2], expected);
}

function geniusArtistMatches(expected: string, rawArtist: string): boolean {
  if (areArtistsMatching(expected, rawArtist)) return true;
  const base = stripTrailingGroups(rawArtist);
  return base !== rawArtist && areArtistsMatching(expected, base);
}

/**
 * Only accept a result whose cleaned title matches exactly and whose primary
 * artist passes the shared transliteration-aware artist matcher. Genius has no
 * duration, so this is the only guard against covers and translations.
 */
function selectGeniusSong(
  songs: GeniusSong[],
  title: string,
  artist: string,
): GeniusSong | null {
  const cleaned = cleanTrackTitle(title, artist);
  const wantedTitle = normalizeForMatch(cleaned.title || title);
  const wantedArtist = cleaned.artist || artist;
  if (!wantedTitle || !wantedArtist) return null;

  for (const song of songs) {
    const rawArtist = geniusSongArtist(song);
    const artistNames = song.artist_names?.trim() ?? "";
    if (
      isGeniusTranslationArtist(rawArtist) ||
      isGeniusTranslationArtist(artistNames)
    ) {
      continue;
    }
    const songTitle = song.title ?? song.title_with_featured ?? "";
    if (!rawArtist || !songTitle) continue;

    if (!geniusTitleMatches(wantedTitle, songTitle)) continue;
    if (!geniusArtistMatches(wantedArtist, rawArtist)) continue;
    return song;
  }
  return null;
}

function geniusSongUrl(song: GeniusSong): string | null {
  const raw = song.url ?? (song.path ? `${GENIUS_ORIGIN}${song.path}` : "");
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (url.hostname !== "genius.com" && url.hostname !== "www.genius.com") {
      return null;
    }
    if (!/\/[^/]+-lyrics\/?$/.test(url.pathname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

interface GeniusAlbum {
  _type?: string;
  name?: string;
  full_title?: string;
  url?: string;
  artist?: { name?: string };
}

function geniusAlbumUrl(album: GeniusAlbum): string | null {
  const raw = (album.url ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.hostname !== "genius.com" && url.hostname !== "www.genius.com") return null;
    if (!/^\/albums\/[^/]+\/[^/]+\/?$/.test(url.pathname)) return null;
    return `${GENIUS_ORIGIN}${url.pathname}`;
  } catch {
    return null;
  }
}

function normalizeAlbumName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[’'`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function selectGeniusAlbum(
  albums: GeniusAlbum[],
  title: string,
  artist: string,
): GeniusAlbum | null {
  const wantedTitle = normalizeAlbumName(title);
  const wantedArtist = normalizeForMatch(artist);
  if (!wantedTitle) return null;
  for (const album of albums) {
    const name = (album.name ?? album.full_title ?? "").trim();
    if (!name) continue;
    if (normalizeAlbumName(name) !== wantedTitle) continue;
    const rawArtist = (album.artist?.name ?? "").trim();
    if (wantedArtist && rawArtist && !geniusArtistMatches(wantedArtist, rawArtist)) continue;
    return album;
  }
  if (!wantedArtist) {
    for (const album of albums) {
      const name = (album.name ?? album.full_title ?? "").trim();
      if (name && normalizeAlbumName(name) === wantedTitle) return album;
    }
  }
  return null;
}

async function geniusSearchAlbums(query: string): Promise<GeniusAlbum[]> {
  try {
    const response = await net.fetch(
      `${GENIUS_ORIGIN}/api/search/multi?q=${encodeURIComponent(query)}`,
      {
        headers: GENIUS_SEARCH_HEADERS,
        signal: AbortSignal.timeout(GENIUS_TIMEOUT_MS),
      },
    );
    if (!response.ok) return [];
    const payload = (await response.json()) as GeniusSearchPayload;
    const albums: GeniusAlbum[] = [];
    const seen = new Set<string>();
    for (const section of payload.response?.sections ?? []) {
      for (const hit of section.hits ?? []) {
        const result = hit.result as unknown as GeniusAlbum | undefined;
        if (!result) continue;
        const type = (hit.type ?? result._type ?? "").toLowerCase();
        if (type !== "album") continue;
        const url = result.url ?? "";
        if (!url || seen.has(url)) continue;
        seen.add(url);
        albums.push(result);
      }
    }
    return albums;
  } catch {
    return [];
  }
}

export async function resolveGeniusAlbumUrl(input: {
  title: string;
  artist: string;
}): Promise<string | null> {
  const title = input.title.trim();
  const artist = input.artist.trim();
  const query = [artist, title].filter(Boolean).join(" ").trim();
  if (!query) return null;
  try {
    const albums = await geniusSearchAlbums(query);
    const album = selectGeniusAlbum(albums, title, artist);
    return album ? geniusAlbumUrl(album) : null;
  } catch (error) {
    console.warn(
      "[links] Genius album lookup failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

interface GeniusArtist {
  _type?: string;
  name?: string;
  url?: string;
}

function geniusArtistUrl(artist: GeniusArtist): string | null {
  const raw = (artist.url ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.hostname !== "genius.com" && url.hostname !== "www.genius.com") return null;
    if (!/^\/artists\/[^/]+\/?$/.test(url.pathname)) return null;
    return `${GENIUS_ORIGIN}${url.pathname}`;
  } catch {
    return null;
  }
}

function normalizeArtistName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^\\p{L}\\p{N}]+/gu, " ")
    .trim();
}

async function geniusSearchArtists(query: string): Promise<GeniusArtist[]> {
  try {
    const response = await net.fetch(
      `${GENIUS_ORIGIN}/api/search/multi?q=${encodeURIComponent(query)}`,
      {
        headers: GENIUS_SEARCH_HEADERS,
        signal: AbortSignal.timeout(GENIUS_TIMEOUT_MS),
      },
    );
    if (!response.ok) return [];
    const payload = (await response.json()) as GeniusSearchPayload;
    const artists: GeniusArtist[] = [];
    const seen = new Set<string>();
    for (const section of payload.response?.sections ?? []) {
      for (const hit of section.hits ?? []) {
        const result = hit.result as unknown as GeniusArtist | undefined;
        if (!result) continue;
        const type = (hit.type ?? result._type ?? "").toLowerCase();
        if (type !== "artist") continue;
        const url = result.url ?? "";
        if (!url || seen.has(url)) continue;
        seen.add(url);
        artists.push(result);
      }
    }
    return artists;
  } catch {
    return [];
  }
}

export async function resolveGeniusArtistUrl(name: string): Promise<string | null> {
  const query = name.trim();
  if (!query) return null;
  const wanted = normalizeArtistName(query);
  try {
    const artists = await geniusSearchArtists(query);
    for (const artist of artists) {
      const candidate = normalizeArtistName(artist.name ?? "");
      if (candidate && candidate === wanted) {
        const url = geniusArtistUrl(artist);
        if (url) return url;
      }
    }
    // fallback: first artist result when names are close by contains
    for (const artist of artists) {
      const candidate = normalizeArtistName(artist.name ?? "");
      if (!candidate) continue;
      if (candidate.includes(wanted) || wanted.includes(candidate)) {
        const url = geniusArtistUrl(artist);
        if (url) return url;
      }
    }
  } catch (error) {
    console.warn(
      "[links] Genius artist lookup failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
  return null;
}


/** Find the `</div>` matching a `<div>` whose opening tag ends at `start`. */
function geniusDivBounds(
  html: string,
  start: number,
): { contentEnd: number; end: number } | null {
  const tags = /<div\b[^>]*>|<\/div\s*>/gi;
  tags.lastIndex = start;
  let depth = 1;
  let tag: RegExpExecArray | null;
  while ((tag = tags.exec(html))) {
    if (tag[0][1] === "/") {
      depth -= 1;
      if (depth === 0) return { contentEnd: tag.index, end: tags.lastIndex };
    } else {
      depth += 1;
    }
  }
  return null;
}

function extractGeniusContainers(html: string): string[] {
  const containers: string[] = [];
  const open = /<div\b[^>]*\bdata-lyrics-container="true"[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = open.exec(html))) {
    const bounds = geniusDivBounds(html, open.lastIndex);
    if (!bounds) break;
    containers.push(html.slice(open.lastIndex, bounds.contentEnd));
    open.lastIndex = bounds.end;
  }
  return containers;
}

/** Drop contributor headers / ad blocks that share the lyrics container. */
function removeGeniusExcluded(fragment: string): string {
  const open = /<div\b[^>]*\bdata-exclude-from-selection="true"[^>]*>/gi;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = open.exec(fragment))) {
    const bounds = geniusDivBounds(fragment, open.lastIndex);
    if (!bounds) break;
    result += fragment.slice(cursor, match.index);
    cursor = bounds.end;
    open.lastIndex = bounds.end;
  }
  return result + fragment.slice(cursor);
}

function decodeGeniusEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return value.replace(
    /&(#x?[0-9a-f]+|[a-z]+);/gi,
    (entity, body: string) => {
      if (body.startsWith("#")) {
        const hex = body[1]?.toLowerCase() === "x";
        const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
          return entity;
        }
        try {
          return String.fromCodePoint(code);
        } catch {
          return entity;
        }
      }
      return named[body.toLowerCase()] ?? entity;
    },
  );
}

function geniusHtmlToText(fragment: string): string {
  // A sentinel survives whitespace normalization, so real <br> breaks stay
  // distinct from the source formatting newlines between tags.
  let text = removeGeniusExcluded(fragment);
  text = text.replace(/<br\s*\/?>/gi, "\u0000");
  text = text.replace(/<\/(?:p|div|h[1-6]|li|blockquote)>/gi, "\u0000");
  text = text.replace(/<[^>]*>/g, "");
  text = decodeGeniusEntities(text);
  text = text.replace(/\s+/g, " ");
  text = text.replace(/\u0000/g, "\n");
  return text
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseGeniusLyrics(html: string): string | null {
  const parts = extractGeniusContainers(html)
    .map(geniusHtmlToText)
    .filter(Boolean);
  if (parts.length === 0) return null;
  const content = parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  return content || null;
}

async function geniusSearchCandidates(
  track: TrackRecord,
): Promise<GeniusSong[]> {
  const cleaned = cleanTrackTitle(track.title, track.artist);
  const query = [cleaned.artist || track.artist, cleaned.title || track.title]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (!query) return [];

  try {
    // Genius sits behind Cloudflare, which rejects Node's TLS fingerprint from
    // Electron with 403. Chromium's network stack gets the normal response.
    const response = await net.fetch(
      `${GENIUS_ORIGIN}/api/search/multi?q=${encodeURIComponent(query)}`,
      {
        headers: GENIUS_SEARCH_HEADERS,
        signal: AbortSignal.timeout(GENIUS_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      console.warn("[lyrics] Genius search HTTP", response.status);
      return [];
    }
    const payload = (await response.json()) as GeniusSearchPayload;
    const songs: GeniusSong[] = [];
    const seen = new Set<string>();
    for (const section of payload.response?.sections ?? []) {
      for (const hit of section.hits ?? []) {
        const song = hit.result;
        if (!song) continue;
        if ((hit.type ?? song._type) !== "song") continue;
        const key = song.url ?? song.path ?? "";
        if (!key || seen.has(key)) continue;
        seen.add(key);
        songs.push(song);
      }
    }
    return songs;
  } catch (error) {
    console.warn(
      "[lyrics] Genius search failed:",
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}

async function fetchGenius(track: TrackRecord): Promise<string | null> {
  try {
    const songs = await geniusSearchCandidates(track);
    const song = selectGeniusSong(songs, track.title, track.artist);
    if (!song) return null;
    const url = geniusSongUrl(song);
    if (!url) return null;

    const response = await net.fetch(url, {
      headers: GENIUS_PAGE_HEADERS,
      signal: AbortSignal.timeout(12_000),
      redirect: "follow",
    });
    if (!response.ok) {
      console.warn("[lyrics] Genius page HTTP", response.status);
      return null;
    }
    return parseGeniusLyrics(await response.text());
  } catch (error) {
    console.warn("[lyrics] Genius failed:", error);
    return null;
  }
}

async function runProvider(
  id: ProviderId,
  store: LibraryStore,
  track: TrackRecord,
): Promise<{ content: string; instrumental: boolean } | null> {
  switch (id) {
    case "lrclib":
      return fetchLrclib(track);
    case "spotify": {
      const spDc = store.getSetting("spotify_sp_dc")?.trim() ?? "";
      const spKey = store.getSetting("spotify_sp_key")?.trim() ?? "";
      const content = await fetchSpotify(track, spDc, spKey, store);
      return content ? { content, instrumental: false } : null;
    }
    case "apple": {
      const content = await fetchApple(track, store);
      return content ? { content, instrumental: false } : null;
    }
    case "musixmatch": {
      const result = await fetchMusixmatch(track, store);
      return result.content ? { content: result.content, instrumental: result.instrumental } : null;
    }
    case "embedded": {
      const content = await embeddedLyrics(track.path);
      return content ? { content, instrumental: false } : null;
    }
    case "genius": {
      const content = await fetchGenius(track);
      return content ? { content, instrumental: false } : null;
    }
    default:
      return null;
  }
}

export function cachedLyrics(store: LibraryStore, trackId: number): LyricsPayload | null {
  const cached = store.getLyrics(trackId);
  // Ignore legacy cache entries whose "synced" flag came from a single
  // repeated timestamp; they would freeze the whole lyric at 00:00.
  const best =
    cached.find((item) => isUsableSynced(item.content)) ??
    cached.find((item) => !item.synced);
  if (best) return buildPayload(trackId, "cache", best.content);
  return null;
}

export async function resolveLyrics(
  store: LibraryStore,
  track: TrackRecord,
  force: boolean,
): Promise<LyricsPayload> {
  if (!force) {
    const cached = cachedLyrics(store, track.id);
    if (cached) return cached;
  }

  const lrcPath = sidecarPath(track.path);
  if (existsSync(lrcPath)) {
    try {
      const content = readFileSync(lrcPath, "utf8").trim();
      if (content) {
        cache(store, track, "local", content);
        return buildPayload(track.id, "local", content);
      }
    } catch {
      // ignore unreadable sidecar
    }
  }

  // A plain-text result from a higher-priority provider must not hide synced
  // lyrics from a lower-priority one. Keep the first plain result as a
  // fallback and keep looking for timestamps.
  let fallback: { provider: string; content: string } | null = null;

  for (const provider of parseProviders(store)) {
    if (!provider.enabled) continue;
    const result = await runProvider(provider.id, store, track);
    if (!result) continue;
    if (result.instrumental) {
      return buildPayload(track.id, provider.id, "", true);
    }
    if (result.content) {
      const payload = buildPayload(track.id, provider.id, result.content);
      if (payload.synced) {
        cache(store, track, provider.id, result.content);
        return payload;
      }
      if (!fallback) {
        fallback = { provider: provider.id, content: result.content };
      }
    }
  }

  if (fallback) {
    cache(store, track, fallback.provider, fallback.content);
    return buildPayload(track.id, fallback.provider, fallback.content);
  }

  throw new Error("No lyrics found");
}

export interface StreamLyricsInput {
  trackId?: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
}

/**
 * Lyrics for a virtual stream row. It has no local file, so the sidecar,
 * embedded-tags and track-id cache paths are skipped; the online providers get
 * the same title/artist/duration metadata they use for library tracks.
 */
export async function resolveStreamLyrics(
  store: LibraryStore,
  input: StreamLyricsInput,
): Promise<LyricsPayload> {
  const pseudo: TrackRecord = {
    id: -1,
    path: "",
    title: input.title,
    artist: input.artist,
    album: input.album ?? "",
    albumArtist: input.artist,
    spotifyTrackId: input.trackId?.trim() || null,
    genre: null,
    year: null,
    trackNo: null,
    durationMs: Math.max(0, input.durationMs ?? 0),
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

  let fallback: { provider: string; content: string } | null = null;

  for (const provider of parseProviders(store)) {
    if (!provider.enabled || provider.id === "embedded") continue;
    const result = await runProvider(provider.id, store, pseudo);
    if (!result) continue;
    if (result.instrumental) {
      return buildPayload(-1, provider.id, "", true);
    }
    if (result.content) {
      const payload = buildPayload(-1, provider.id, result.content);
      if (payload.synced) return payload;
      if (!fallback) {
        fallback = { provider: provider.id, content: result.content };
      }
    }
  }

  if (fallback) {
    return buildPayload(-1, fallback.provider, fallback.content);
  }
  throw new Error("No lyrics found");
}

/* ------------------------------------------------------------------------- */
/* Provider diagnostics (Settings → Test Connection + scripts/test-providers) */
/* ------------------------------------------------------------------------- */

export type TestProviderId =
  | "lrclib"
  | "spotify"
  | "apple"
  | "musixmatch"
  | "genius";

export interface ProviderTestResult {
  provider: TestProviderId;
  ok: boolean;
  status: number | null;
  statusText: string;
  code?: number | null;
  lines: number;
  synced: boolean;
  syncType?: string;
  sample: string[];
  message: string;
}

export const PROVIDER_TEST_TRACK = {
  title: "Blinding Lights",
  artist: "The Weeknd",
  album: "After Hours",
  durationSeconds: 200,
  spotifyId: "0VjIjW4GlUZAMYd2vXMi3b",
} as const;

function statusText(status: number | null): string {
  if (status === null) return "ERROR";
  const names: Record<number, string> = {
    200: "OK",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    429: "Too Many Requests",
  };
  return `${status} ${names[status] ?? "Error"}`;
}

function sampleLines(content: string, count = 2): string[] {
  return content
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\[[^\]]*\]\s*/, "")
        .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, "")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, count);
}

function resultBase(provider: TestProviderId): ProviderTestResult {
  return {
    provider,
    ok: false,
    status: null,
    statusText: "ERROR",
    lines: 0,
    synced: false,
    sample: [],
    message: "",
  };
}

function diagnosticsTrack(): TrackRecord {
  return {
    id: -1,
    path: "",
    title: PROVIDER_TEST_TRACK.title,
    artist: PROVIDER_TEST_TRACK.artist,
    album: PROVIDER_TEST_TRACK.album,
    albumArtist: null,
    genre: null,
    year: null,
    trackNo: null,
    durationMs: PROVIDER_TEST_TRACK.durationSeconds * 1000,
    format: "mp3",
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

async function testLrclib(): Promise<ProviderTestResult> {
  const result = resultBase("lrclib");
  try {
    const found = await fetchLrclib(diagnosticsTrack());
    result.status = found ? 200 : 404;
    result.statusText = statusText(result.status);
    if (!found) {
      result.message = "LRCLIB has no match for this track after all three search steps.";
      return result;
    }
    if (found.instrumental) {
      result.ok = true;
      result.message = "Instrumental track";
      return result;
    }
    result.ok = true;
    result.lines = found.content.split(/\r?\n/).filter((line) => line.trim()).length;
    result.synced = isSynced(found.content);
    result.sample = sampleLines(found.content);
    result.message = `LRCLIB found ${result.lines} lines (3-step fallback)`;
    return result;
  } catch (error) {
    result.message = `Network error: ${error instanceof Error ? error.message : String(error)}`;
    return result;
  }
}

async function testSpotify(
  spDc: string,
  spKey: string,
): Promise<ProviderTestResult> {
  const result = resultBase("spotify");
  if (!spDc || !spKey) {
    result.message =
      "sp_dc and sp_key cookies are both required. Log in with Spotify in Settings → Providers.";
    return result;
  }

  const auth = await spotifyAccessToken(spDc, spKey);
  result.status = auth.status;
  result.statusText = statusText(auth.status);
  if (!auth.token) {
    result.message = auth.message ?? spotifyStatusMessage(auth.status ?? 0);
    return result;
  }

  try {
    const response = await fetch(
      `https://spclient.wg.spotify.com/color-lyrics/v2/track/${PROVIDER_TEST_TRACK.spotifyId}?format=json&vocalRemoval=false&market=from_token`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Cookie: spotifyCookieHeader(spDc, spKey),
          "User-Agent": USER_AGENT,
          "app-platform": "WebPlayer",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(9_000),
      },
    );
    result.status = response.status;
    result.statusText = statusText(response.status);
    if (!response.ok) {
      result.message = spotifyStatusMessage(response.status);
      return result;
    }
    const payload = (await response.json()) as {
      lyrics?: {
        syncType?: string;
        lines?: Array<{ startTimeMs?: string | number; words?: string }>;
      };
    };
    const lines = payload.lyrics?.lines ?? [];
    const content = lines.map((line) => (line.words ?? "").trim()).filter(Boolean);
    if (content.length === 0) {
      result.message = "Spotify responded 200 but returned no lyric lines";
      return result;
    }
    result.ok = true;
    result.lines = content.length;
    result.synced = payload.lyrics?.syncType !== "UNSYNCED";
    result.syncType = payload.lyrics?.syncType ?? "UNKNOWN";
    result.sample = content.slice(0, 2);
    result.message = `Spotify returned ${result.syncType}`;
    return result;
  } catch (error) {
    result.message = `Network error: ${error instanceof Error ? error.message : String(error)}`;
    return result;
  }
}

async function testApple(store: LibraryStore): Promise<ProviderTestResult> {
  const result = resultBase("apple");
  try {
    const track = diagnosticsTrack();
    const id = await resolveAppleTrackId(track, store);
    if (!id) {
      result.status = 404;
      result.statusText = statusText(404);
      result.message =
        "iTunes Search found no matching Apple Music track for this title.";
      return result;
    }

    const content = await fetchAppleLyricsById(id);
    if (!content) {
      result.status = 404;
      result.statusText = statusText(404);
      result.message = `Apple Music has no lyrics for catalog id ${id}, or the free proxy is unavailable.`;
      return result;
    }

    const wordSynced = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/.test(content);
    result.ok = true;
    result.status = 200;
    result.statusText = statusText(200);
    result.lines = content.split(/\r?\n/).filter((line) => line.trim()).length;
    result.synced = isSynced(content);
    result.syncType = wordSynced ? "Syllable" : result.synced ? "Line" : "Plain";
    result.sample = sampleLines(content);
    result.message = `Apple Music found ${result.lines} lines via the free Lyrically proxy (id ${id})`;
    return result;
  } catch (error) {
    result.message = `Network error: ${error instanceof Error ? error.message : String(error)}`;
    return result;
  }
}

async function testGenius(): Promise<ProviderTestResult> {
  const result = resultBase("genius");
  try {
    const track = diagnosticsTrack();
    const songs = await geniusSearchCandidates(track);
    if (songs.length === 0) {
      result.status = 404;
      result.statusText = statusText(404);
      result.message =
        "Genius search returned no results (or Cloudflare blocked the request).";
      return result;
    }

    const song = selectGeniusSong(songs, track.title, track.artist);
    if (!song) {
      result.status = 404;
      result.statusText = statusText(404);
      result.message =
        "Genius results did not match the title and artist exactly.";
      return result;
    }

    const url = geniusSongUrl(song);
    if (!url) {
      result.status = 404;
      result.statusText = statusText(404);
      result.message = "Genius returned a song without a valid lyrics page.";
      return result;
    }

    const response = await net.fetch(url, {
      headers: GENIUS_PAGE_HEADERS,
      signal: AbortSignal.timeout(12_000),
      redirect: "follow",
    });
    result.status = response.status;
    result.statusText = statusText(response.status);
    if (!response.ok) {
      result.message = `Genius page returned ${result.statusText}`;
      return result;
    }

    const content = parseGeniusLyrics(await response.text());
    if (!content) {
      result.message = "Genius page loaded but no lyrics container was found.";
      return result;
    }

    result.ok = true;
    result.lines = content.split(/\r?\n/).filter((line) => line.trim()).length;
    result.synced = false;
    result.syncType = "Plain";
    result.sample = sampleLines(content);
    result.message = `Genius found ${result.lines} lines of plain text`;
    return result;
  } catch (error) {
    result.message = `Network error: ${error instanceof Error ? error.message : String(error)}`;
    return result;
  }
}

async function testMusixmatch(store: LibraryStore): Promise<ProviderTestResult> {
  const result = resultBase("musixmatch");
  try {
    const attempt = await fetchMusixmatch(diagnosticsTrack(), store);
    result.status = attempt.status;
    result.code = attempt.code;
    result.statusText = statusText(attempt.status);
    if (!attempt.content) {
      result.message =
        attempt.message ?? "Musixmatch returned no subtitle for this track.";
      return result;
    }
    result.ok = true;
    result.lines = attempt.content.split(/\r?\n/).filter((line) => line.trim()).length;
    result.synced = isSynced(attempt.content);
    result.sample = sampleLines(attempt.content);
    result.message = attempt.wordLevel
      ? `Musixmatch found ${result.lines} lines with word-level karaoke`
      : `Musixmatch found ${result.lines} lines (autonomous token)`;
    return result;
  } catch (error) {
    result.message = `Network error: ${error instanceof Error ? error.message : String(error)}`;
    return result;
  }
}

export interface ProviderCredentials {
  spDc?: string;
  spKey?: string;
}

export async function testProvider(
  store: LibraryStore,
  provider: TestProviderId,
  credentials?: ProviderCredentials,
): Promise<ProviderTestResult> {
  switch (provider) {
    case "lrclib":
      return testLrclib();
    case "spotify":
      return testSpotify(
        credentials?.spDc !== undefined
          ? credentials.spDc.trim()
          : (store.getSetting("spotify_sp_dc")?.trim() ?? ""),
        credentials?.spKey !== undefined
          ? credentials.spKey.trim()
          : (store.getSetting("spotify_sp_key")?.trim() ?? ""),
      );
    case "apple":
      return testApple(store);
    case "musixmatch":
      return testMusixmatch(store);
    case "genius":
      return testGenius();
    default:
      throw new Error(`Unknown provider: ${String(provider)}`);
  }
}

/** Pure Genius helpers exercised by `scripts/test-genius.cjs`. */
export const geniusTestUtils = {
  isGeniusTranslationArtist,
  selectGeniusSong,
  geniusSongUrl,
  parseGeniusLyrics,
};

/** Apple helpers exercised by `scripts/test-apple.cjs`. */
export const appleTestUtils = {
  selectAppleTrack,
  parseAppleTimecode,
  appleTtmlToLrc,
  fetchAppleLyricsById,
  resolveAppleTrackId,
  scrapeAppleDeveloperToken,
  appleAmpSearchTracks,
  appleQueryTitle,
  normalizeForMatch,
};

