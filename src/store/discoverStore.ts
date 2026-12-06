import { create } from "zustand";

import { backend } from "@/lib/api";
import type {
  DiscoverFeedbackRequest,
  DiscoverPayload,
  DiscoverTrack,
} from "@/types";

const FEED_SIZE = 28;

/**
 * The old Familiar ↔ Hidden Gems slider is gone. Ranking stays at its
 * balanced default so cached rows keep the familiar order users saw before.
 */
const DISCOVER_BALANCE = 0.45;

/** Stable per-generation jitter so reordering never reshuffles rows. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

/**
 * Blend the neutral score toward obscurity with a fixed balanced weight.
 * The overlap/similarity order stays the dominant signal.
 */
export function discoverRank(track: DiscoverTrack): number {
  const familiarity =
    track.overlapScore * 0.5 +
    track.similarityScore * 0.35 +
    track.freshnessScore * 0.15;
  const value =
    familiarity * (1 - DISCOVER_BALANCE) +
    track.obscurityScore * DISCOVER_BALANCE * 0.85 +
    track.score * 0.2;
  return value;
}

function trackArtistKeys(track: DiscoverTrack): string[] {
  const names = track.artists.length > 0 ? track.artists : [track.artist];
  return [
    ...new Set(
      names
        .map((name) => name.trim().toLocaleLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** Mirror the backend's version-family collapse for the visible feed. */
function feedTitleKey(track: DiscoverTrack): string {
  const primary = (track.artists[0] ?? track.artist)
    .trim()
    .toLocaleLowerCase();
  const title = track.title
    .replace(
      /\s*[\[(](?:sped up|speed up|slowed|reverb|remix|remaster(?:ed)?|piano|acoustic|instrumental|live|extended|radio edit|version|prod\.?\s+by[^)\]]*)[)\]]/gi,
      " ",
    )
    .replace(
      /\s+-\s+(?:sped up|speed up|slowed|reverb|remix|remaster(?:ed)?|piano|acoustic|instrumental|live|extended|radio edit|version).*$/i,
      " ",
    )
    .replace(/\s+prod\.?\s+by\s+.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
  return `${title}|${primary}`;
}

/**
 * Order cached rows for the fixed balanced ranking. Max two tracks per
 * credited artist, one row per version family, with a seeded weighted shuffle
 * so the feed feels alive but stable.
 */
export function buildDiscoverFeed(
  tracks: DiscoverTrack[],
  seed = 1,
  limit = FEED_SIZE,
): DiscoverTrack[] {
  const random = seededRandom(seed * 2654435761);
  const ranked = tracks
    .map((track) => ({
      track,
      rank: discoverRank(track) + random() * 0.06,
    }))
    .sort((a, b) => b.rank - a.rank || a.track.key.localeCompare(b.track.key));

  const perArtist = new Map<string, number>();
  const families = new Set<string>();
  const feed: DiscoverTrack[] = [];
  for (const { track } of ranked) {
    const artistKeys = trackArtistKeys(track);
    if (
      artistKeys.some((key) => (perArtist.get(key) ?? 0) >= 2)
    ) {
      continue;
    }
    const family = feedTitleKey(track);
    if (families.has(family)) continue;
    families.add(family);
    for (const key of artistKeys) {
      perArtist.set(key, (perArtist.get(key) ?? 0) + 1);
    }
    feed.push(track);
    if (feed.length >= limit) break;
  }
  return feed;
}

interface DiscoverState {
  payload: DiscoverPayload | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  initialized: boolean;
  feedbackBusy: string | null;
  ensureLoaded: () => Promise<void>;
  refresh: () => Promise<void>;
  dislike: (track: DiscoverTrack) => Promise<void>;
  skip: (track: DiscoverTrack) => Promise<void>;
}

export const useDiscoverStore = create<DiscoverState>((set, get) => ({
  payload: null,
  loading: false,
  refreshing: false,
  error: null,
  initialized: false,
  feedbackBusy: null,

  ensureLoaded: async () => {
    if (get().loading) return;
    set({ loading: true, error: null });
    try {
      const payload = await backend.getDiscover();
      set({ payload, loading: false, initialized: true });
    } catch (error) {
      set({
        loading: false,
        initialized: true,
        error:
          error instanceof Error
            ? error.message
            : "Discover could not be loaded.",
      });
    }
  },

  refresh: async () => {
    if (get().refreshing) return;
    set({ refreshing: true, error: null });
    try {
      const payload = await backend.refreshDiscover();
      set({ payload, refreshing: false, initialized: true });
    } catch (error) {
      set({
        refreshing: false,
        error:
          error instanceof Error
            ? error.message
            : "Discover could not be refreshed.",
      });
      throw error;
    }
  },

  dislike: async (track) => {
    if (get().feedbackBusy) return;
    set({ feedbackBusy: track.key });
    const request: DiscoverFeedbackRequest = {
      action: "dislike",
      trackKey: track.key,
      trackId: track.id || undefined,
      title: track.title,
      artist: track.artist,
    };
    try {
      const payload = await backend.sendDiscoverFeedback(request);
      set({ payload, feedbackBusy: null });
    } catch (error) {
      set({
        feedbackBusy: null,
        error:
          error instanceof Error
            ? error.message
            : "Feedback could not be saved.",
      });
    }
  },

  skip: async (track) => {
    const request: DiscoverFeedbackRequest = {
      action: "skip",
      trackKey: track.key,
      trackId: track.id || undefined,
      title: track.title,
      artist: track.artist,
    };
    try {
      const payload = await backend.sendDiscoverFeedback(request);
      set({ payload });
    } catch {
      // Skips are a light signal; a failed write must not interrupt playback.
    }
  },
}));
