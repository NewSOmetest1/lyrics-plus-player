import { useEffect, useMemo, useRef } from "react";

import type { DiscoverTrack } from "@/types";
import { spotifyKey } from "@/lib/spotifyMatch";
import { streamSpotifyId } from "@/components/player/StreamActions";
import { useDiscoverStore } from "@/store/discoverStore";
import { usePlayerStore } from "@/store/playerStore";

const SKIP_WINDOW_MS = 15_000;

function matchesStream(
  track: DiscoverTrack,
  streamId: string,
  title: string,
  artist: string,
): boolean {
  if (track.id && streamId && track.id === streamId) return true;
  return (
    spotifyKey(track.title) === spotifyKey(title) &&
    spotifyKey(track.artist) === spotifyKey(artist)
  );
}

/**
 * Watches playback globally so a Discover track abandoned inside the first
 * fifteen seconds is recorded as a skip even after the view unmounts into
 * karaoke. Only tracks that came from a loaded Discover payload are tracked.
 */
export function DiscoverSkipBridge() {
  const payload = useDiscoverStore((state) => state.payload);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const skip = useDiscoverStore((state) => state.skip);
  const tracked = useRef<{
    key: string;
    track: DiscoverTrack;
    startedAt: number;
  } | null>(null);
  const skipped = useRef(new Set<string>());

  const candidates = useMemo(
    () => [...(payload?.tracks ?? []), ...(payload?.deepCuts ?? [])],
    [payload],
  );

  useEffect(() => {
    const abandon = (previous: NonNullable<typeof tracked.current>) => {
      if (
        Date.now() - previous.startedAt < SKIP_WINDOW_MS &&
        !skipped.current.has(previous.key)
      ) {
        skipped.current.add(previous.key);
        void skip(previous.track);
      }
    };

    const streamId =
      currentTrack?.isStream ? streamSpotifyId(currentTrack) : "";
    const match = currentTrack?.isStream
      ? candidates.find((track) =>
          matchesStream(
            track,
            streamId,
            currentTrack.title,
            currentTrack.artist,
          ),
        )
      : undefined;

    const previous = tracked.current;
    if (!match) {
      if (previous) abandon(previous);
      tracked.current = null;
      return;
    }
    if (previous?.key === match.key) return;
    if (previous) abandon(previous);
    tracked.current = {
      key: match.key,
      track: match,
      startedAt: Date.now(),
    };
  }, [candidates, currentTrack, skip]);

  return null;
}
