import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Heart, Sparkles } from "lucide-react";
import { usePlayerStore } from "@/store/playerStore";
import { useTrackMenuStore } from "@/store/contextMenuStore";
import { cn } from "@/lib/cn";
import { formatBitrate, formatQuality, formatTime } from "@/lib/format";
import { CoverArt } from "@/components/ui/CoverArt";
import { ArtistLinks } from "@/components/artists/ArtistLinks";
import {
  StreamSaveButton,
  streamFormatLabel,
  streamSourceLabel,
  toggleTrackLike,
  useTrackLiked,
} from "@/components/player/StreamActions";
import { TrackLinksMenu } from "@/components/player/TrackLinksMenu";
import {
  openArtistForAlbum,
  openLocalTrackAlbum,
} from "@/lib/navigationTargets";

export function NowPlayingPanel() {
  const track = usePlayerStore((state) => state.currentTrack);
  const tracks = usePlayerStore((state) => state.playbackQueue);
  const queueIndex = usePlayerStore((state) => state.queueIndex);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const openMenu = useTrackMenuStore((state) => state.openMenu);
  const liked = useTrackLiked(track);

  const order = usePlayerStore((state) => state.shuffleOrder);
  const repeat = usePlayerStore((state) => state.repeat);
  const toggleQueue = usePlayerStore((state) => state.toggleQueue);
  const listRef = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(0);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(([entry]) => {
      setCapacity(Math.floor(entry.contentRect.height / 44));
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const position = !track ? -1 : order.length ? order.indexOf(queueIndex) : queueIndex;
  const repeating = Boolean(track) && (repeat === "one" || (repeat === "all" && tracks.length === 1));
  const remaining = repeat === "all" && track ? tracks.length - 1 : tracks.length - position - 1;
  const count = repeating ? 1 : Math.max(0, remaining);
  const queue = Array.from({ length: Math.min(count, capacity) }, (_, offset) => {
    const index = (position + offset + 1) % tracks.length;
    return order[index] ?? index;
  });

  return (
    <aside className="now-playing-content flex h-full min-h-0 w-full min-w-0 shrink-0 flex-col">
      <div className="now-playing-card lucid-glass-panel glass flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <span className="text-[9.5px] font-bold uppercase tracking-[0.2em] text-white/30">
            Now playing
          </span>
          <TrackLinksMenu track={track} />
        </div>

        <div className="relative mx-auto mt-3 w-full min-w-0 max-w-[max(128px,calc(100vh-510px))]">
          <motion.div
            whileHover={{ scale: 1.015 }}
            transition={{ duration: 0.35, ease: [0.2, 0, 0, 1] }}
            className="relative"
            onContextMenu={
              track
                ? (event) => {
                    event.preventDefault();
                    openMenu(track, event.clientX, event.clientY);
                  }
                : undefined
            }
          >
            <CoverArt
              track={track}
              full
              className="aspect-square w-full rounded-xl shadow-[0_24px_60px_-18px_rgba(0,0,0,.85)]"
              iconClassName="h-10 w-10"
            />
          </motion.div>
        </div>

        <div className="mt-4 min-w-0">
          {track ? (
            <button
              type="button"
              onClick={() => {
                void openLocalTrackAlbum(track, () => {
                  void playTrack(track);
                });
              }}
              title={track.title}
              className="block max-w-full truncate text-left font-display text-[21px] font-extrabold leading-tight tracking-[-0.02em] text-white transition hover:text-accent/90"
            >
              {track.title}
            </button>
          ) : (
            <h2 className="truncate font-display text-[21px] font-extrabold leading-tight tracking-[-0.02em] text-white">
              Nothing playing
            </h2>
          )}
          {track ? (
            <ArtistLinks
              artistString={track.artist}
              className="mt-1 block truncate text-[12.5px] text-white/60"
            />
          ) : (
            <p className="mt-1 truncate text-[12.5px] text-white/45">
              Choose a track from your library
            </p>
          )}
          {track && (
            <p className="mt-0.5 truncate text-[11px] text-white/50 [@media(max-height:780px)]:hidden">
              <button
                type="button"
                onClick={() =>
                  openArtistForAlbum(
                    track.albumArtist?.trim() || track.artist,
                    { title: track.album },
                  )
                }
                title={track.album}
                className="max-w-full truncate text-left transition hover:text-white/55 hover:underline hover:decoration-white/20 hover:underline-offset-2"
              >
                {track.album}
              </button>
            </p>
          )}
        </div>

        {track && (
          <div className="mt-3 flex min-w-0 flex-wrap items-center gap-1">
            <span className="format-badge format-badge--accent max-w-full truncate rounded-md border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.1em]">
              {streamFormatLabel(track)}
            </span>
            <span className="format-badge max-w-full truncate rounded-md border px-1.5 py-0.5 text-[9px] font-medium">
              {track.isStream ? streamSourceLabel(track) : formatQuality(track)}
            </span>
            {track.bitrate && (
              <span className="format-badge max-w-full truncate rounded-md border px-1.5 py-0.5 text-[9px] font-medium">
                {formatBitrate(track.bitrate)}
              </span>
            )}
          </div>
        )}

        <div className="mt-4 flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (track) toggleTrackLike(track);
            }}
            disabled={!track}
            className={cn(
              "flex h-8 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[10.5px] font-semibold transition disabled:pointer-events-none disabled:opacity-40",
              liked
                ? "border-accent/30 bg-accent-soft text-accent"
                : "border-white/[0.08] bg-white/[0.04] text-white/45 hover:bg-white/[0.08] hover:text-white/75",
            )}
          >
            <Heart className={cn("h-3.5 w-3.5 shrink-0", liked && "fill-current")} />
            {liked ? "Liked" : "Like"}
          </button>

          {track?.isStream && <StreamSaveButton track={track} />}
        </div>

        <div className="my-3 h-px shrink-0 bg-white/[0.06]" />

        <button
          type="button"
          onClick={toggleQueue}
          aria-label="Open full queue (Q)"
          title="Open full queue (Q)"
          className="flex shrink-0 items-center justify-between text-white/55 transition hover:text-white"
        >
          <span className="flex items-center gap-1.5 text-[9.5px] font-bold uppercase tracking-[0.18em]">
            <Sparkles className="h-3 w-3" />
            {repeating ? "On repeat" : "Up next"}
          </span>
          <span className="text-[10px] tabular-nums">{count}</span>
        </button>

        <div ref={listRef} className="mt-1 min-h-0 flex-1 overflow-hidden">
          {repeating ? (
            <p className="truncate py-2 text-[11px] text-white/65">{track?.title}</p>
          ) : count === 0 ? (
            <p className="py-3 text-center text-[10.5px] leading-relaxed text-white/50">
              {tracks.length ? "End of queue" : "Queue is empty."}
            </p>
          ) : (
            queue.map((slot, index) => {
              const item = tracks[slot];
              return (
                <motion.div
                  key={`${item.id}-${slot}`}
                  onClick={() => void playTrack(item, 0, tracks, { queueIndex: slot })}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openMenu(item, event.clientX, event.clientY);
                  }}
                  initial={{ opacity: 0, x: 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.3, delay: index * 0.04, ease: [0.2, 0, 0, 1] }}
                  className="group flex h-[44px] w-full cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-white/[0.05]"
                >
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      void playTrack(item, 0, tracks, { queueIndex: slot });
                    }}
                    aria-label={`Play ${item.title}`}
                    className="shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                  >
                    <CoverArt
                      track={item}
                      className="h-8 w-8 shrink-0 rounded-md"
                      iconClassName="h-3.5 w-3.5"
                      showInitials={false}
                    />
                  </button>
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        void openLocalTrackAlbum(item, () => {
                          void playTrack(item, 0, tracks, { queueIndex: slot });
                        });
                      }}
                      onDoubleClick={(event) => event.stopPropagation()}
                      title={item.title}
                      className="block max-w-full truncate text-left text-[11px] font-medium text-white/65 transition hover:text-white hover:underline hover:decoration-white/20 hover:underline-offset-2 group-hover:text-white"
                    >
                      {item.title}
                    </button>
                    <ArtistLinks
                      artistString={item.artist}
                      className="block truncate text-[9.5px] text-white/50"
                    />
                  </div>
                  <span className="text-[9px] tabular-nums text-white/50">
                    {formatTime(item.durationMs)}
                  </span>
                </motion.div>
              );
            })
          )}
        </div>

      </div>
    </aside>
  );
}
