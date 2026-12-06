import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Check,
  Disc3,
  Heart,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Radio,
  RefreshCw,
  Sparkles,
  ThumbsDown,
  X,
} from "lucide-react";

import type {
  DiscoverArtist,
  DiscoverRadioMix,
  DiscoverRadioMixSummary,
  DiscoverRadioTrack,
  DiscoverTrack,
  Track,
} from "@/types";
import { backend } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatTime } from "@/lib/format";
import { findLocalTrack } from "@/lib/spotifyMatch";
import { streamTrack } from "@/lib/streamTrack";
import { useDiscoverStore, buildDiscoverFeed } from "@/store/discoverStore";
import { usePlayerStore } from "@/store/playerStore";
import { useToastStore } from "@/store/toastStore";
import { ArtistLinks } from "@/components/artists/ArtistLinks";
import {
  StreamSaveButton,
  streamSpotifyId,
  toggleTrackLike,
  useTrackLiked,
} from "@/components/player/StreamActions";

function toStreamTrack(track: DiscoverTrack): Track {
  return streamTrack(
    {
      spotifyId: track.id,
      title: track.title,
      artist: track.artist,
      artists: track.artists,
      album: track.album,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      releaseId: track.albumId
        ? `spotify-album-${track.albumId}`
        : track.id
          ? `spotify-track-${track.id}`
          : undefined,
    },
    "full",
  );
}

function radioToStreamTrack(track: DiscoverRadioTrack): Track {
  return streamTrack(
    {
      spotifyId: track.id,
      title: track.title,
      artist: track.artist,
      artists: track.artists,
      album: track.album,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      releaseId: track.albumId
        ? `spotify-album-${track.albumId}`
        : `spotify-track-${track.id}`,
    },
    "full",
  );
}

function relativeTime(timestamp: number): string {
  if (!timestamp) return "not generated yet";
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function sliderLabel(value: number): string {
  if (value < 0.2) return "Comfort zone";
  if (value < 0.45) return "Familiar";
  if (value < 0.65) return "Balanced";
  if (value < 0.85) return "Adventurous";
  return "Deep dive";
}

function sourceLabel(source: string): string {
  switch (source) {
    case "radio":
      return "Radio";
    case "spotify":
      return "Partner";
    case "collab":
      return "Collab";
    case "deep-cut":
      return "Deep cut";
    case "artist-top":
      return "Artist top";
    default:
      return source;
  }
}

function isSameTrack(
  track: { id: string; title: string; artist: string },
  current: Track | null,
): boolean {
  if (!current) return false;
  const id = current.isStream
    ? streamSpotifyId(current)
    : (current.spotifyTrackId?.trim() ?? "");
  if (track.id && id) return track.id === id;
  return (
    track.title.toLocaleLowerCase() === current.title.toLocaleLowerCase() &&
    track.artist.toLocaleLowerCase() === current.artist.toLocaleLowerCase()
  );
}

function ReasonBadge({ reason }: { reason: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-accent/20 bg-accent/[0.07] px-2 py-0.5 text-[9.5px] font-semibold text-accent/85">
      <Sparkles className="h-2.5 w-2.5 shrink-0" />
      <span className="truncate">{reason}</span>
    </span>
  );
}

function MixRow({
  track,
  index,
  active,
  playing,
  busy,
  onPlay,
  onDislike,
}: {
  track: DiscoverTrack;
  index: number;
  active: boolean;
  playing: boolean;
  busy: boolean;
  onPlay: () => void;
  onDislike: () => void;
}) {
  const stream = useMemo(() => toStreamTrack(track), [track]);
  const liked = useTrackLiked(stream);
  const canLike = Boolean(track.id);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onPlay}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPlay();
        }
      }}
      className={cn(
        "group flex items-center gap-3 rounded-xl border px-2.5 py-2 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent/60",
        active
          ? "border-accent/25 bg-accent/[0.06]"
          : "border-transparent hover:border-white/[0.06] hover:bg-white/[0.035]",
      )}
    >
      <span
        className={cn(
          "w-5 shrink-0 text-center text-[10.5px] font-bold tabular-nums",
          active ? "text-accent" : "text-white/25",
        )}
      >
        {active && playing ? (
          <span className="inline-flex items-end gap-[2px]" aria-label="Playing">
            <span className="h-2 w-[2px] animate-pulse rounded-full bg-accent" />
            <span className="h-3 w-[2px] animate-pulse rounded-full bg-accent [animation-delay:120ms]" />
            <span className="h-1.5 w-[2px] animate-pulse rounded-full bg-accent [animation-delay:240ms]" />
          </span>
        ) : (
          String(index + 1).padStart(2, "0")
        )}
      </span>

      <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/[0.04]">
        {track.coverUrl ? (
          <img
            src={track.coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-white/20">
            <Music2 className="h-4 w-4" />
          </div>
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
          <Play className="h-4 w-4 fill-white text-white" />
        </span>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p
            className={cn(
              "truncate text-[12.5px] font-semibold",
              active ? "text-accent" : "text-white/85",
            )}
            title={track.title}
          >
            {track.title}
          </p>
          <ReasonBadge reason={track.reason} />
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10.5px] text-white/35">
          <ArtistLinks artistString={track.artist} className="truncate" />
          {track.album && (
            <>
              <span className="text-white/15">·</span>
              <span className="truncate">{track.album}</span>
            </>
          )}
          {track.sources.some((source) => source !== "spotify") && (
            <span className="hidden shrink-0 text-[9px] font-bold uppercase tracking-[0.08em] text-white/20 sm:inline">
              {track.sources
                .filter((source) =>
                  ["radio", "collab", "deep-cut", "artist-top"].includes(
                    source,
                  ),
                )
                .slice(0, 2)
                .map(sourceLabel)
                .join(" · ")}
            </span>
          )}
        </div>
      </div>

      <span className="hidden w-10 shrink-0 text-right text-[10.5px] tabular-nums text-white/30 sm:inline">
        {track.durationMs > 0 ? formatTime(track.durationMs) : "—"}
      </span>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            toggleTrackLike(stream);
          }}
          disabled={!canLike}
          aria-label={liked ? `Unlike ${track.title}` : `Like ${track.title}`}
          title={
            canLike
              ? liked
                ? "Remove from Liked Songs"
                : "Add to Liked Songs"
              : "Spotify is required to like this track"
          }
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-30",
            liked
              ? "text-accent"
              : "text-white/30 hover:bg-white/[0.06] hover:text-white/75",
          )}
        >
          <Heart className={cn("h-3.5 w-3.5", liked && "fill-current")} />
        </button>
        <StreamSaveButton track={stream} iconOnly />
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onDislike();
          }}
          disabled={busy}
          aria-label={`Not interested in ${track.title}`}
          title="Not interested"
          className="flex h-7 w-7 items-center justify-center rounded-full text-white/25 transition-colors hover:bg-rose-500/10 hover:text-rose-300 disabled:pointer-events-none disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ThumbsDown className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}

function ArtistRailCard({
  artist,
  onOpen,
}: {
  artist: DiscoverArtist;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group w-[148px] shrink-0 rounded-2xl border border-white/[0.05] bg-white/[0.02] p-2.5 text-left outline-none transition hover:border-white/[0.12] hover:bg-white/[0.05] focus-visible:ring-2 focus-visible:ring-accent/60"
      title={`Open ${artist.name}`}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-full bg-white/[0.04]">
        {artist.imageUrl ? (
          <img
            src={artist.imageUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-white/20">
            <Disc3 className="h-7 w-7" />
          </div>
        )}
      </div>
      <p className="mt-2.5 truncate text-[12px] font-semibold text-white/80">
        {artist.name}
      </p>
      <p className="mt-0.5 line-clamp-2 text-[9.5px] leading-snug text-white/30">
        {artist.reason}
      </p>
    </button>
  );
}

function DeepCutCard({
  track,
  active,
  playing,
  onPlay,
}: {
  track: DiscoverTrack;
  active: boolean;
  playing: boolean;
  onPlay: () => void;
}) {
  const stream = useMemo(() => toStreamTrack(track), [track]);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onPlay}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPlay();
        }
      }}
      className={cn(
        "group w-[178px] shrink-0 rounded-2xl border p-2.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-accent/60",
        active
          ? "border-accent/30 bg-accent/[0.07]"
          : "border-white/[0.05] bg-white/[0.02] hover:border-white/[0.12] hover:bg-white/[0.05]",
      )}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-white/[0.04]">
        {track.coverUrl ? (
          <img
            src={track.coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-white/20">
            <Music2 className="h-6 w-6" />
          </div>
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-black shadow-glow">
            {active && playing ? (
              <span className="flex items-end gap-[2px]">
                <span className="h-2.5 w-[2px] animate-pulse rounded-full bg-black" />
                <span className="h-4 w-[2px] animate-pulse rounded-full bg-black [animation-delay:120ms]" />
                <span className="h-2 w-[2px] animate-pulse rounded-full bg-black [animation-delay:240ms]" />
              </span>
            ) : (
              <Play className="ml-0.5 h-4 w-4 fill-current" />
            )}
          </span>
        </span>
      </div>
      <p
        className={cn(
          "mt-2 truncate text-[11.5px] font-semibold",
          active ? "text-accent" : "text-white/80",
        )}
        title={track.title}
      >
        {track.title}
      </p>
      <p className="mt-0.5 truncate text-[10px] text-white/30">
        {track.artist}
      </p>
      <div className="mt-1.5 flex items-center justify-between gap-1">
        <span className="truncate text-[9px] font-semibold text-accent/70">
          {track.reason}
        </span>
        <StreamSaveButton track={stream} iconOnly className="h-6 w-6" />
      </div>
    </div>
  );
}

function mixFormatLabel(format: string | undefined): string {
  switch (format) {
    case "daily-mix":
      return "Daily Mix";
    case "discover-weekly":
      return "Discover Weekly";
    case "release-radar":
      return "Release Radar";
    case "inspiredby-mix":
      return "Radio";
    default:
      return "";
  }
}

function RadioMixCard({
  mix,
  onOpen,
}: {
  mix: DiscoverRadioMixSummary;
  onOpen: () => void;
}) {
  const subtitle =
    mix.description ||
    (mix.kind === "made-for-you"
      ? mixFormatLabel(mix.format) || "Spotify playlist"
      : `From ${mix.seedArtist} radio`);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`Open ${mix.name}`}
      className="group w-[184px] shrink-0 overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.02] text-left outline-none transition hover:border-white/[0.14] hover:bg-white/[0.045] focus-visible:ring-2 focus-visible:ring-accent/60"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-white/[0.04]">
        {mix.coverUrl ? (
          <img
            src={mix.coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-white/20">
            <Radio className="h-6 w-6" />
          </div>
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-black">
            <ListMusic className="h-4 w-4" />
          </span>
        </span>
      </div>
      <div className="p-2.5">
        <p
          className="truncate text-[12px] font-semibold text-white/80"
          title={mix.name}
        >
          {mix.name}
        </p>
        <p
          className="mt-0.5 truncate text-[10px] text-white/30"
          title={subtitle}
        >
          {subtitle}
        </p>
        <p className="mt-1 text-[9px] font-semibold uppercase tracking-[0.08em] text-white/25">
          {mix.trackCount} tracks
        </p>
      </div>
    </button>
  );
}

function RadioMixDialog({
  summary,
  mix,
  loading,
  currentTrack,
  playing,
  resolveTrack,
  onClose,
  onPlay,
}: {
  summary: DiscoverRadioMixSummary;
  mix: DiscoverRadioMix | null;
  loading: boolean;
  currentTrack: Track | null;
  playing: boolean;
  resolveTrack: (track: DiscoverRadioTrack) => Track;
  onClose: () => void;
  onPlay: (index: number) => void;
}) {
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const tracks = mix?.tracks ?? [];
  const subtitle =
    summary.description ||
    (summary.kind === "made-for-you"
      ? mixFormatLabel(summary.format) || "Spotify playlist"
      : `From ${summary.seedArtist} radio`);
  const formatLabel = mixFormatLabel(summary.format);

  return createPortal(
    <div
      className="fixed inset-0 z-[185] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm sm:p-6"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="radio-mix-title"
        className="settings-modal flex max-h-[min(88vh,780px)] w-full max-w-[720px] flex-col overflow-hidden rounded-2xl"
      >
        <header className="flex items-start gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-white/[0.04]">
            {summary.coverUrl ? (
              <img
                src={summary.coverUrl}
                alt=""
                className="h-full w-full object-cover"
                draggable={false}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-white/20">
                <Radio className="h-6 w-6" />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-bold uppercase tracking-[0.14em] text-accent/70">
              {summary.kind === "made-for-you"
                ? "Spotify made for you"
                : "Spotify radio"}
            </p>
            <h2
              id="radio-mix-title"
              className="truncate text-[16px] font-bold text-white"
            >
              {summary.name}
            </h2>
            <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-relaxed text-white/35">
              {subtitle}
            </p>
            <p className="mt-1 text-[10px] text-white/25">
              {summary.trackCount} tracks
              {summary.seedArtist
                ? ` · ${summary.seedArtist}`
                : formatLabel
                  ? ` · ${formatLabel}`
                  : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close radio mix"
            className="rounded-full p-1.5 text-white/30 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-white/30">
            {loading ? "Loading playlist…" : `${tracks.length} tracks`}
          </span>
          <button
            type="button"
            onClick={() => onPlay(0)}
            disabled={loading || tracks.length === 0}
            className="flex h-8 items-center gap-1.5 rounded-full border border-accent/25 bg-accent/[0.08] px-3.5 text-[11px] font-bold text-accent transition hover:bg-accent/[0.14] disabled:opacity-40"
          >
            <Play className="h-3 w-3 fill-current" />
            Play all
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
          {loading ? (
            <div className="flex h-44 items-center justify-center gap-2 text-[11px] text-white/35">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading radio playlist…
            </div>
          ) : tracks.length === 0 ? (
            <div className="flex h-44 items-center justify-center text-[11px] text-white/35">
              No tracks resolved for this mix.
            </div>
          ) : (
            tracks.map((track, index) => {
              const stream = resolveTrack(track);
              const local = !stream.isStream;
              const active = local
                ? currentTrack?.path === stream.path
                : isSameTrack(track, currentTrack);
              return (
                <div
                  key={`${track.id}-${index}`}
                  className={cn(
                    "group flex items-center gap-2 rounded-lg px-2.5 py-2 transition",
                    active ? "bg-accent/[0.08]" : "hover:bg-white/[0.04]",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onPlay(index)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <span
                      className={cn(
                        "w-5 shrink-0 text-center text-[10px] font-bold tabular-nums",
                        active ? "text-accent" : "text-white/25",
                      )}
                    >
                      {active && playing ? (
                        <span className="inline-flex items-end gap-[2px]">
                          <span className="h-2 w-[2px] animate-pulse rounded-full bg-accent" />
                          <span className="h-3 w-[2px] animate-pulse rounded-full bg-accent [animation-delay:120ms]" />
                          <span className="h-1.5 w-[2px] animate-pulse rounded-full bg-accent [animation-delay:240ms]" />
                        </span>
                      ) : (
                        String(index + 1).padStart(2, "0")
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block truncate text-[12px] font-semibold",
                          active ? "text-accent" : "text-white/80",
                        )}
                        title={track.title}
                      >
                        {track.title}
                      </span>
                      <span className="block truncate text-[10px] text-white/30">
                        {track.artist}
                      </span>
                    </span>
                  </button>
                  <span className="hidden w-10 shrink-0 text-right text-[10px] tabular-nums text-white/25 sm:inline">
                    {track.durationMs > 0
                      ? formatTime(track.durationMs)
                      : "—"}
                  </span>
                  {local ? (
                    <span
                      title="Already in your library"
                      className="flex h-7 w-7 shrink-0 items-center justify-center text-emerald-300/70"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </span>
                  ) : (
                    <StreamSaveButton
                      track={stream}
                      iconOnly
                      className="h-7 w-7"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onPlay(index)}
                    aria-label={`Play ${track.title}`}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/30 transition hover:bg-white/[0.06] hover:text-white/80"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function DiscoverView() {
  const payload = useDiscoverStore((state) => state.payload);
  const loading = useDiscoverStore((state) => state.loading);
  const refreshing = useDiscoverStore((state) => state.refreshing);
  const error = useDiscoverStore((state) => state.error);
  const slider = useDiscoverStore((state) => state.slider);
  const feedbackBusy = useDiscoverStore((state) => state.feedbackBusy);
  const initialized = useDiscoverStore((state) => state.initialized);
  const ensureLoaded = useDiscoverStore((state) => state.ensureLoaded);
  const refresh = useDiscoverStore((state) => state.refresh);
  const setSlider = useDiscoverStore((state) => state.setSlider);
  const dislike = useDiscoverStore((state) => state.dislike);

  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const playing = usePlayerStore((state) => state.isPlaying);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const localTracks = usePlayerStore((state) => state.tracks);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const [openingArtist, setOpeningArtist] = useState<string | null>(null);
  const [radioCache, setRadioCache] = useState<Map<string, DiscoverRadioMix>>(
    () => new Map(),
  );
  const [radioDetail, setRadioDetail] =
    useState<DiscoverRadioMixSummary | null>(null);
  const [radioDetailMix, setRadioDetailMix] =
    useState<DiscoverRadioMix | null>(null);
  const [radioDetailLoading, setRadioDetailLoading] = useState(false);
  const radioRequestRef = useRef(0);

  useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  const feed = useMemo(
    () =>
      payload
        ? buildDiscoverFeed(payload.tracks, slider, payload.generatedAt)
        : [],
    [payload, slider],
  );

  const deepCuts = useMemo(() => {
    if (!payload) return [];
    const inFeed = new Set(feed.map((track) => track.key));
    return payload.deepCuts
      .filter((track) => !inFeed.has(track.key))
      .slice(0, 12);
  }, [payload, feed]);

  const isActive = useCallback(
    (track: DiscoverTrack) => isSameTrack(track, currentTrack),
    [currentTrack],
  );

  /**
   * Radio mixes contain liked and already-downloaded tracks on purpose. Play
   * the local file when one matches instead of opening another stream.
   */
  const resolveRadioTrack = useCallback(
    (track: DiscoverRadioTrack): Track =>
      findLocalTrack(localTracks, {
        id: track.id,
        title: track.title,
        artist: track.artist,
        artists: track.artists,
        durationMs: track.durationMs,
      }) ?? radioToStreamTrack(track),
    [localTracks],
  );

  const playRows = (tracks: DiscoverTrack[], index: number) => {
    if (tracks.length === 0) return;
    const queue = tracks.map(toStreamTrack);
    const row = queue[Math.max(0, Math.min(index, queue.length - 1))];
    if (!row) return;
    void playTrack(row, 0, queue);
  };

  const openRadioMix = async (mix: DiscoverRadioMixSummary) => {
    const request = radioRequestRef.current + 1;
    radioRequestRef.current = request;
    setRadioDetail(mix);
    setRadioDetailMix(null);
    setRadioDetailLoading(true);
    try {
      let resolved = radioCache.get(mix.id);
      if (!resolved) {
        const fetched = await backend.getDiscoverRadioMix(mix.id);
        if (fetched) {
          resolved = fetched;
          setRadioCache((previous) => {
            const next = new Map(previous);
            next.set(mix.id, fetched);
            return next;
          });
        }
      }
      if (request !== radioRequestRef.current) return;
      if (!resolved) {
        useToastStore.getState().push({
          kind: "error",
          title: "Could not load radio mix",
          description: mix.name,
        });
        setRadioDetail(null);
        return;
      }
      setRadioDetailMix(resolved);
    } catch (error) {
      if (request !== radioRequestRef.current) return;
      useToastStore.getState().push({
        kind: "error",
        title: "Could not load radio mix",
        description: error instanceof Error ? error.message : String(error),
      });
      setRadioDetail(null);
    } finally {
      if (request === radioRequestRef.current) {
        setRadioDetailLoading(false);
      }
    }
  };

  const closeRadioMix = useCallback(() => {
    radioRequestRef.current += 1;
    setRadioDetail(null);
    setRadioDetailMix(null);
    setRadioDetailLoading(false);
  }, []);

  const playRadioMix = (mix: DiscoverRadioMix, index: number) => {
    const queue = mix.tracks.map(resolveRadioTrack);
    if (queue.length === 0) return;
    const row = queue[Math.max(0, Math.min(index, queue.length - 1))];
    if (!row) return;
    void playTrack(row, 0, queue);
  };

  const handleRefresh = () => {
    void refresh()
      .then(() => {
        useToastStore.getState().push({
          kind: "success",
          title: "Discover refreshed",
          description: "A new mix was built from your listening history.",
        });
      })
      .catch(() => undefined);
  };

  const handleOpenArtist = async (artist: DiscoverArtist) => {
    if (openingArtist) return;
    setOpeningArtist(artist.key);
    try {
      let spotifyId = artist.id;
      if (!spotifyId) {
        const resolved = await backend.resolveSpotifyArtist(artist.name);
        spotifyId = resolved?.id ?? null;
      }
      openArtist(artist.name, spotifyId ?? undefined);
    } catch {
      openArtist(artist.name);
    } finally {
      setOpeningArtist(null);
    }
  };

  const topAnchors = payload?.anchors.slice(0, 8) ?? [];
  const generated = payload ? relativeTime(payload.generatedAt) : "";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-5 lg:px-8">
        <header className="relative flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.22em] text-accent/80">
              <Sparkles className="h-3 w-3" />
              Discover
            </p>
            <h1 className="mt-1 font-display text-[32px] font-extrabold leading-tight tracking-[-0.03em] text-white lg:text-[38px]">
              Your daily mix
            </h1>
            <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-white/35">
              Built from {payload?.stats.localTracks ?? 0} local tracks
              {payload && payload.stats.likedTracks > 0
                ? ` · ${payload.stats.likedTracks} liked`
                : ""}{" "}
              · {payload?.tracks.length ?? 0} candidates · refreshed {generated}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {payload?.engines.map((engine) => (
              <span
                key={engine}
                className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-white/40"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/70" />
                {engine}
              </span>
            ))}
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="flex h-9 items-center gap-2 rounded-full bg-accent px-5 text-[12px] font-bold text-black shadow-glow transition hover:brightness-110 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
            >
              {refreshing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {refreshing ? "Rebuilding…" : "Refresh"}
            </button>
          </div>
        </header>

        {topAnchors.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[9.5px] font-bold uppercase tracking-[0.16em] text-white/25">
              Based on
            </span>
            {topAnchors.map((anchor) => (
              <button
                key={anchor.name}
                type="button"
                onClick={() => openArtist(anchor.name)}
                className="rounded-full border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-white/45 transition hover:border-accent/30 hover:text-accent"
                title={`${anchor.name} · ${anchor.trackCount} tracks · ${anchor.likedTracks} liked`}
              >
                {anchor.name}
              </button>
            ))}
          </div>
        )}

        {payload && payload.warnings.length > 0 && (
          <details className="mt-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5 text-[10.5px] text-white/40">
            <summary className="cursor-pointer select-none font-semibold text-white/55">
              {payload.warnings.length} discovery warning
              {payload.warnings.length === 1 ? "" : "s"}
            </summary>
            <ul className="mt-1.5 space-y-1">
              {payload.warnings.map((warning, index) => (
                <li key={`${warning}-${index}`} className="truncate">
                  {warning}
                </li>
              ))}
            </ul>
          </details>
        )}

        {error && (
          <div className="mt-3 rounded-xl border border-rose-400/15 bg-rose-500/[0.06] px-3.5 py-2.5 text-[11px] text-rose-200/75">
            {error}
          </div>
        )}

        <section className="lucid-glass-panel glass mt-5 rounded-2xl px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-white/60">
              <Sparkles className="h-3.5 w-3.5 text-accent" />
              Mix dial
            </div>
            <span className="rounded-full border border-accent/20 bg-accent/[0.08] px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.1em] text-accent">
              {sliderLabel(slider)}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <span className="w-[74px] shrink-0 text-[10px] font-semibold uppercase tracking-[0.08em] text-white/35">
              Familiar
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={slider}
              onChange={(event) => setSlider(Number(event.target.value))}
              className="range-input min-w-0 flex-1"
              style={
                { "--range-progress": `${slider * 100}%` } as CSSProperties
              }
              aria-label="Familiar to hidden gems"
            />
            <span className="w-[88px] shrink-0 text-right text-[10px] font-semibold uppercase tracking-[0.08em] text-accent/80">
              Hidden Gems
            </span>
          </div>
          <p className="mt-1.5 text-[10px] leading-relaxed text-white/25">
            The slider reorders the cached mix instantly. Pull left for
            familiar picks, right for deeper cuts — no extra network requests.
          </p>
        </section>

        {loading && !payload ? (
          <div className="flex h-64 items-center justify-center gap-2 text-[12px] text-white/35">
            <Loader2 className="h-4 w-4 animate-spin" />
            Building your taste graph…
          </div>
        ) : !payload || payload.tracks.length === 0 ? (
          <div className="lucid-glass-panel glass mt-6 flex flex-col items-center rounded-2xl px-6 py-16 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
              <Sparkles className="h-6 w-6" />
            </span>
            <h2 className="mt-4 font-display text-[18px] font-bold text-white/85">
              {initialized ? "Nothing to recommend yet" : "Discover is loading"}
            </h2>
            <p className="mt-1.5 max-w-md text-[11.5px] leading-relaxed text-white/35">
              Scan a music folder and play a few tracks so Discover can learn
              your taste, then press Refresh.
            </p>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="mt-5 flex h-9 items-center gap-2 rounded-full bg-accent px-5 text-[11.5px] font-bold text-black transition hover:brightness-110 disabled:opacity-50"
            >
              {refreshing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Build Discover
            </button>
          </div>
        ) : (
          <>
            {(payload.madeForYou?.length ?? 0) > 0 && (
              <section className="mt-6">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <h2 className="font-display text-[16px] font-bold tracking-tight text-white/85">
                      Spotify made for you
                    </h2>
                    <p className="mt-0.5 text-[10.5px] text-white/30">
                      Daily Mixes, Discover Weekly and Release Radar from your
                      account
                    </p>
                  </div>
                  <span className="text-[10px] font-semibold text-white/25">
                    {payload.madeForYou.length} mixes
                  </span>
                </div>
                <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
                  {payload.madeForYou.map((mix) => (
                    <RadioMixCard
                      key={mix.id}
                      mix={mix}
                      onOpen={() => void openRadioMix(mix)}
                    />
                  ))}
                </div>
              </section>
            )}

            {(payload.mixes?.length ?? 0) > 0 && (
              <section className="mt-6">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <h2 className="font-display text-[16px] font-bold tracking-tight text-white/85">
                      Radio mixes
                    </h2>
                    <p className="mt-0.5 text-[10.5px] text-white/30">
                      Native Spotify radio built from your latest likes
                    </p>
                  </div>
                  <span className="text-[10px] font-semibold text-white/25">
                    {payload.mixes.length} mixes
                  </span>
                </div>
                <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
                  {payload.mixes.map((mix) => (
                    <RadioMixCard
                      key={mix.id}
                      mix={mix}
                      onOpen={() => void openRadioMix(mix)}
                    />
                  ))}
                </div>
              </section>
            )}

            {payload.artists.length > 0 && (
              <section className="mt-6">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <h2 className="font-display text-[16px] font-bold tracking-tight text-white/85">
                      New artists for you
                    </h2>
                    <p className="mt-0.5 text-[10.5px] text-white/30">
                      Drawn from related-artist graphs and your local
                      collaborations
                    </p>
                  </div>
                  <span className="text-[10px] font-semibold text-white/25">
                    {payload.artists.length} artists
                  </span>
                </div>
                <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
                  {payload.artists.map((artist) => (
                    <ArtistRailCard
                      key={artist.key}
                      artist={artist}
                      onOpen={() => void handleOpenArtist(artist)}
                    />
                  ))}
                </div>
                {openingArtist && (
                  <p className="flex items-center gap-1.5 text-[10px] text-white/30">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Opening artist…
                  </p>
                )}
              </section>
            )}

            <section className="mt-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="font-display text-[16px] font-bold tracking-tight text-white/85">
                    Daily Mix
                  </h2>
                  <p className="mt-0.5 text-[10.5px] text-white/30">
                    {feed.length} tracks · max two per artist · skip inside 15 s
                    to tune the mix
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => playRows(feed, 0)}
                  className="flex h-8 items-center gap-1.5 rounded-full border border-accent/25 bg-accent/[0.08] px-3.5 text-[11px] font-bold text-accent transition hover:bg-accent/[0.14] active:scale-[0.98]"
                >
                  <Play className="h-3 w-3 fill-current" />
                  Play mix
                </button>
              </div>

              <div className="mt-3 space-y-0.5">
                {feed.map((track, index) => (
                  <MixRow
                    key={track.key}
                    track={track}
                    index={index}
                    active={isActive(track)}
                    playing={playing}
                    busy={feedbackBusy === track.key}
                    onPlay={() => playRows(feed, index)}
                    onDislike={() => {
                      if (isActive(track)) {
                        void usePlayerStore.getState().pausePlayback();
                      }
                      void dislike(track);
                    }}
                  />
                ))}
              </div>
            </section>

            {deepCuts.length > 0 && (
              <section className="mt-7">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <h2 className="font-display text-[16px] font-bold tracking-tight text-white/85">
                      Deep cuts
                    </h2>
                    <p className="mt-0.5 text-[10.5px] text-white/30">
                      Lower-profile tracks from the artists you already play
                    </p>
                  </div>
                  <span className="text-[10px] font-semibold text-white/25">
                    {deepCuts.length} tracks
                  </span>
                </div>
                <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
                  {deepCuts.map((track) => (
                    <DeepCutCard
                      key={track.key}
                      track={track}
                      active={isActive(track)}
                      playing={playing}
                      onPlay={() =>
                        playRows(
                          deepCuts,
                          deepCuts.findIndex((item) => item.key === track.key),
                        )
                      }
                    />
                  ))}
                </div>
              </section>
            )}

            <div className="mt-7 flex items-center justify-between gap-3 rounded-xl border border-white/[0.05] bg-white/[0.015] px-3.5 py-2.5">
              <p className="text-[10px] leading-relaxed text-white/25">
                Streams resolve through the existing player and load karaoke
                lyrics. Likes and FLAC downloads use your current Spotify
                session.
              </p>
              <button
                type="button"
                onClick={() => {
                  usePlayerStore.getState().navigate({ type: "karaoke" });
                }}
                className="flex shrink-0 items-center gap-1 text-[10px] font-semibold text-white/40 transition hover:text-accent"
              >
                Now playing
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </>
        )}
      </div>

      {radioDetail && (
        <RadioMixDialog
          summary={radioDetail}
          mix={radioDetailMix}
          loading={radioDetailLoading}
          currentTrack={currentTrack}
          playing={playing}
          resolveTrack={resolveRadioTrack}
          onClose={closeRadioMix}
          onPlay={(index) => {
            if (radioDetailMix) playRadioMix(radioDetailMix, index);
          }}
        />
      )}
    </div>
  );
}
