import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  X,
} from "lucide-react";

import type { Track } from "@/types";
import { backend, type TrackLinkService } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useToastStore } from "@/store/toastStore";
import { IconButton } from "@/components/ui/IconButton";

const EASE = [0.2, 0, 0, 1] as const;
const PANEL_WIDTH = 356;
const PANEL_GAP = 8;
const VIEWPORT_MARGIN = 12;
const COPY_FEEDBACK_MS = 1500;
const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

const SERVICE_LABEL: Record<TrackLinkService, string> = {
  spotify: "Spotify",
  genius: "Genius",
};

interface LinkEntry {
  url: string | null;
  pending: boolean;
  failed: boolean;
}

type LinkEntries = Record<TrackLinkService, LinkEntry>;

const EMPTY_ENTRIES: LinkEntries = {
  spotify: { url: null, pending: false, failed: false },
  genius: { url: null, pending: false, failed: false },
};

type CachedLinks = Partial<Record<TrackLinkService, string | null>>;

function trackKey(track: Track | null): string {
  return track
    ? [track.id, track.path, track.title, track.artist].join("\u0000")
    : "";
}

function directSpotifyUrl(track: Track | null): string | null {
  const id = track?.spotifyTrackId ?? track?.streamSpotifyId;
  return id && SPOTIFY_ID_PATTERN.test(id.trim())
    ? `https://open.spotify.com/track/${id.trim()}`
    : null;
}

function prettyLink(service: TrackLinkService, url: string): string {
  try {
    const parsed = new URL(url);
    if (service === "spotify") {
      const id = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
      return `open.spotify.com/track/${id}`;
    }
    return `genius.com${parsed.pathname}`;
  } catch {
    return url;
  }
}

function SpotifyMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill="currentColor"
    >
      <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0Zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02Zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2Zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3Z" />
    </svg>
  );
}

function ServiceBadge({ service }: { service: TrackLinkService }) {
  if (service === "spotify") {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#1DB954] text-[#06130a] shadow-[0_4px_14px_-6px_rgba(29,185,84,.7)]">
        <SpotifyMark className="h-[19px] w-[19px]" />
      </span>
    );
  }
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#FFFF64] text-[#141400] shadow-[0_4px_14px_-6px_rgba(255,255,100,.45)]">
      <span className="font-display text-[15px] font-black leading-none">G</span>
    </span>
  );
}

function RowAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-full text-white/35 outline-none transition hover:bg-white/[0.08] hover:text-white focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-20"
    >
      {children}
    </button>
  );
}

function LinkRow({
  service,
  entry,
  copied,
  onCopy,
  onOpen,
}: {
  service: TrackLinkService;
  entry: LinkEntry;
  copied: boolean;
  onCopy: () => void;
  onOpen: () => void;
}) {
  const label = SERVICE_LABEL[service];
  const available = Boolean(entry.url);

  return (
    <div
      className={cn(
        "group flex items-center gap-2.5 rounded-xl px-2 py-2 transition-colors",
        available ? "hover:bg-white/[0.035]" : "opacity-80",
      )}
    >
      <ServiceBadge service={service} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p className="truncate text-[11.5px] font-semibold text-white/85">
            {label}
          </p>
          {entry.pending && (
            <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin text-accent/70" />
          )}
        </div>
        <p
          className={cn(
            "truncate text-[10px]",
            available
              ? "text-white/35"
              : entry.failed
                ? "text-rose-300/60"
                : "text-white/25",
          )}
          title={entry.url ?? undefined}
        >
          {entry.url
            ? prettyLink(service, entry.url)
            : entry.pending
              ? "Looking up…"
              : entry.failed
                ? "Lookup failed"
                : "No match found"}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <RowAction
          label={`Copy ${label} link`}
          disabled={!available}
          onClick={onCopy}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-300" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </RowAction>
        <RowAction
          label={`Open ${label} in browser`}
          disabled={!available}
          onClick={onOpen}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </RowAction>
      </div>
    </div>
  );
}

export function TrackLinksMenu({ track }: { track: Track | null }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<LinkEntries>(EMPTY_ENTRIES);
  const [copied, setCopied] = useState<TrackLinkService | null>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    width: number;
  } | null>(null);

  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const requestRef = useRef<Record<TrackLinkService, number>>({
    spotify: 0,
    genius: 0,
  });
  const cacheRef = useRef(new Map<string, CachedLinks>());
  const copyTimerRef = useRef<number | null>(null);

  const currentKey = trackKey(track);

  const loadService = useCallback(
    async (target: Track, service: TrackLinkService, force = false) => {
      const request = ++requestRef.current[service];
      const key = trackKey(target);
      setEntries((current) => ({
        ...current,
        [service]: { ...current[service], pending: true, failed: false },
      }));
      try {
        const url = await backend.resolveTrackLink(target, service, force);
        const cached = cacheRef.current.get(key) ?? {};
        cacheRef.current.set(key, { ...cached, [service]: url });
        if (request !== requestRef.current[service]) return;
        setEntries((current) => ({
          ...current,
          [service]: { url, pending: false, failed: false },
        }));
      } catch {
        if (request !== requestRef.current[service]) return;
        setEntries((current) => ({
          ...current,
          [service]: { url: null, pending: false, failed: true },
        }));
      }
    },
    [],
  );

  // A different track invalidates in-flight lookups and closes the panel.
  useEffect(() => {
    requestRef.current.spotify += 1;
    requestRef.current.genius += 1;
    setOpen(false);
    setEntries(EMPTY_ENTRIES);
    setCopied(null);
  }, [currentKey]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const positionPanel = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.max(
      200,
      Math.min(PANEL_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2),
    );
    const height = panelRef.current?.offsetHeight ?? 210;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(
        window.innerWidth - width - VIEWPORT_MARGIN,
        rect.right - width,
      ),
    );
    let top = rect.bottom + PANEL_GAP;
    if (top + height > window.innerHeight - VIEWPORT_MARGIN) {
      top = rect.top - height - PANEL_GAP;
    }
    top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(top, window.innerHeight - height - VIEWPORT_MARGIN),
    );
    setPosition((current) =>
      current &&
      current.left === left &&
      current.top === top &&
      current.width === width
        ? current
        : { left, top, width },
    );
  }, []);

  useLayoutEffect(() => {
    if (open) positionPanel();
  }, [open, positionPanel]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const observer = panel ? new ResizeObserver(() => positionPanel()) : null;
    if (panel) observer?.observe(panel);
    const onResize = () => positionPanel();
    window.addEventListener("resize", onResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [open, positionPanel]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        panelRef.current?.contains(target) ||
        anchorRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggle = () => {
    if (!track) return;
    if (open) {
      setOpen(false);
      return;
    }

    const cached = cacheRef.current.get(currentKey);
    const direct = directSpotifyUrl(track);
    const spotifyKnown = Boolean(direct) || Boolean(cached && "spotify" in cached);
    const geniusKnown = Boolean(cached && "genius" in cached);

    setEntries({
      spotify: {
        url: direct ?? (cached?.spotify ?? null),
        pending: !spotifyKnown,
        failed: false,
      },
      genius: {
        url: cached?.genius ?? null,
        pending: !geniusKnown,
        failed: false,
      },
    });
    setOpen(true);
    setCopied(null);

    if (!spotifyKnown) void loadService(track, "spotify");
    if (!geniusKnown) void loadService(track, "genius");
  };

  const refresh = () => {
    if (!track) return;
    cacheRef.current.delete(currentKey);
    const direct = directSpotifyUrl(track);
    if (direct) {
      setEntries((current) => ({
        ...current,
        spotify: { url: direct, pending: false, failed: false },
      }));
    } else {
      void loadService(track, "spotify", true);
    }
    void loadService(track, "genius", true);
  };

  const copyLink = async (service: TrackLinkService, url: string | null) => {
    if (!url) return;
    const ok = await backend.copyText(url);
    if (!ok) {
      useToastStore.getState().push({
        kind: "error",
        title: "Could not copy link",
        description: "The clipboard is unavailable.",
      });
      return;
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    setCopied(service);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied((current) => (current === service ? null : current));
    }, COPY_FEEDBACK_MS);
    useToastStore.getState().push({
      kind: "success",
      title: `${SERVICE_LABEL[service]} link copied`,
      description: track?.title,
    });
  };

  const openLink = async (service: TrackLinkService, url: string | null) => {
    if (!url) return;
    try {
      await backend.openExternalLink(url);
    } catch (error) {
      useToastStore.getState().push({
        kind: "error",
        title: `Could not open ${SERVICE_LABEL[service]}`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const anyPending = entries.spotify.pending || entries.genius.pending;
  const anyFailed = entries.spotify.failed || entries.genius.failed;

  return (
    <>
      <span ref={anchorRef} className="inline-flex">
        <IconButton
          label="Track links"
          size="sm"
          active={open}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
          disabled={!track}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </IconButton>
      </span>

      {createPortal(
        <AnimatePresence>
          {open && track && (
            <motion.div
              ref={panelRef}
              key="track-links"
              initial={{ opacity: 0, y: -8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.985 }}
              transition={{ duration: 0.2, ease: EASE }}
              role="dialog"
              aria-label={`Links for ${track.title}`}
              style={{
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                width: position?.width ?? PANEL_WIDTH,
                visibility: position ? "visible" : "hidden",
                transformOrigin: "top right",
              }}
              className="lucid-glass-panel glass fixed z-[170] flex flex-col overflow-hidden rounded-2xl border border-white/10 shadow-2xl"
            >
              <div className="flex items-center gap-2 border-b border-white/[0.06] px-3.5 py-3">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-accent">
                  <Link2 className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="font-display text-[12.5px] font-bold text-white">
                    Track links
                  </h2>
                  <p className="truncate text-[9.5px] text-white/35">
                    {track.artist
                      ? `${track.title} — ${track.artist}`
                      : track.title}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={refresh}
                  disabled={anyPending}
                  title="Refresh links"
                  aria-label="Refresh links"
                  className="flex h-6 w-6 items-center justify-center rounded-full text-white/35 transition hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-30"
                >
                  <RefreshCw
                    className={cn("h-3 w-3", anyPending && "animate-spin")}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  title="Close track links"
                  aria-label="Close track links"
                  className="flex h-6 w-6 items-center justify-center rounded-full text-white/35 transition hover:bg-white/[0.08] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="p-1.5">
                <LinkRow
                  service="spotify"
                  entry={entries.spotify}
                  copied={copied === "spotify"}
                  onCopy={() => void copyLink("spotify", entries.spotify.url)}
                  onOpen={() => void openLink("spotify", entries.spotify.url)}
                />
                <LinkRow
                  service="genius"
                  entry={entries.genius}
                  copied={copied === "genius"}
                  onCopy={() => void copyLink("genius", entries.genius.url)}
                  onOpen={() => void openLink("genius", entries.genius.url)}
                />
              </div>

              <div
                className={cn(
                  "flex items-center gap-1.5 border-t border-white/[0.06] px-3.5 py-2 text-[9px]",
                  anyFailed ? "text-rose-300/60" : "text-white/25",
                )}
              >
                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                {anyFailed
                  ? "Some links could not be resolved — refresh to try again"
                  : "Links open in your default browser"}
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
