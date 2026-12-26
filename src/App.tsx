import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePlayerStore } from "@/store/playerStore";
import { usePlaylistStore } from "@/store/playlistStore";
import { useReleasesStore } from "@/store/releasesStore";
import { useDownloadStore } from "@/store/downloadStore";
import {
  flushPendingLikes,
  useSpotifyLikedStore,
} from "@/store/spotifyLikedStore";
import { useArtistCacheStore } from "@/store/artistCacheStore";
import { useToastStore } from "@/store/toastStore";
import { backend, subscribePlayback } from "@/lib/api";
import { useNavigation } from "@/hooks/useNavigation";
import { useSettingsStore } from "@/store/settingsStore";
import { useLucidSettingsStore } from "@/store/lucidSettingsStore";
import {
  TRACK_DELAY_STEP,
  announceTrackDelay,
  useTrackDelayStore,
} from "@/store/trackDelayStore";
import { useSystemIntegration } from "@/hooks/useSystemIntegration";
import { useRenderProbe } from "@/lib/renderProbe";
import { cn } from "@/lib/cn";
import {
  getPersistedSetting,
  PERSISTED_KEYS,
  type PersistedKey,
  setPersistedSetting,
} from "@/lib/persistedSettings";
import { AmbientBackground } from "@/components/background/AmbientBackground";
import { TitleBar, WindowResizeHandles } from "@/components/layout/TitleBar";
import { Sidebar } from "@/components/layout/Sidebar";
import { LibraryView } from "@/components/library/LibraryView";
import { SearchView } from "@/components/search/SearchView";
import { ArtistDetailView } from "@/components/artists/ArtistDetailView";
import { AlbumDetailView } from "@/components/albums/AlbumDetailView";
import { PlaylistView } from "@/components/playlists/PlaylistView";
import { StatsView } from "@/components/stats/StatsView";
import { NewReleasesView } from "@/components/releases/NewReleasesView";
import { DiscoverView } from "@/components/discover/DiscoverView";
import { DiscoverSkipBridge } from "@/components/discover/DiscoverSkipBridge";
import { DownloadDrawer } from "@/components/releases/DownloadDrawer";
import { PlaylistDialog } from "@/components/playlists/PlaylistDialog";
import { TrackContextMenu } from "@/components/playlists/TrackContextMenu";
import { CoverContextMenu } from "@/components/covers/CoverContextMenu";
import { LucidSettingsDialog } from "@/components/settings/LucidSettingsDialog";
import { NowPlayingView } from "@/components/player/NowPlayingView";
import { NowPlayingPanel } from "@/components/player/NowPlayingPanel";
import { PlayerBar } from "@/components/player/PlayerBar";
import { QueuePanel } from "@/components/player/QueuePanel";
import { Toaster } from "@/components/ui/Toaster";

const EASE = [0.2, 0, 0, 1] as const;

/**
 * Keep the OS media-session bridge out of App's render path. The hook reacts to
 * playback changes, so calling it directly inside App would re-render the whole
 * tree on every track/play-state update.
 */
function SystemIntegrationBridge() {
  useRenderProbe("Bridge");
  useSystemIntegration();
  return null;
}

const SIDEBAR_WIDTH_KEY = PERSISTED_KEYS.uiLeftWidth;
const RIGHT_PANEL_WIDTH_KEY = PERSISTED_KEYS.uiRightWidth;
const LEFT_COLLAPSED_KEY = PERSISTED_KEYS.uiLeftCollapsed;
const RIGHT_OPEN_KEY = PERSISTED_KEYS.uiRightOpen;
const SIDEBAR_LIMITS = {
  min: 160,
  max: 420,
  default: 280,
  collapsed: 72,
  snap: 160,
};
const RIGHT_PANEL_LIMITS = {
  min: 160,
  max: 480,
  default: 318,
  snap: 160,
  restore: 320,
};

function readStoredWidth(
  key: PersistedKey,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseFloat(getPersistedSetting(key) ?? "");
  if (Number.isFinite(parsed)) return Math.min(max, Math.max(min, parsed));
  return fallback;
}

function readStoredBool(key: PersistedKey, fallback: boolean): boolean {
  const raw = getPersistedSetting(key);
  if (raw === null) return fallback;
  return raw === "1";
}

function writeStored(key: PersistedKey, value: string): void {
  setPersistedSetting(key, value);
}

function PanelResizeHandle({
  side,
  width,
  min,
  max,
  onResize,
  onDraggingChange,
  className,
}: {
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onDraggingChange: (dragging: boolean) => void;
  className?: string;
}) {
  const latest = useRef(width);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    latest.current = width;
  }, [width]);

  useEffect(
    () => () => {
      cleanup.current?.();
    },
    [],
  );

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    let frame = 0;

    const move = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX;
      const raw = side === "left" ? startWidth + delta : startWidth - delta;
      const next = Math.min(max, Math.max(min, Math.round(raw)));
      latest.current = next;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => onResize(next));
    };

    const finish = () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      document.body.classList.remove("is-resizing");
      onDraggingChange(false);
      cleanup.current = null;
    };

    cleanup.current = finish;
    document.body.classList.add("is-resizing");
    onDraggingChange(true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
  };

  const nudge = (delta: number) => {
    const next = Math.min(max, Math.max(min, latest.current + delta));
    latest.current = next;
    onResize(next);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side === "left" ? "library" : "now playing"} panel`}
      tabIndex={0}
      onPointerDown={startDrag}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          nudge(side === "left" ? -12 : 12);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          nudge(side === "left" ? 12 : -12);
        }
      }}
      className={cn(
        "panel-resize-handle group relative w-[5px] shrink-0 cursor-col-resize touch-none items-center justify-center rounded-full outline-none transition-colors focus-visible:bg-white/[0.06]",
        className,
      )}
    >
      <span className="pointer-events-none h-10 w-[2px] rounded-full bg-white/[0.07] transition-colors duration-200 group-hover:bg-accent/70 group-focus-visible:bg-accent/70" />
    </div>
  );
}

function RightEdgeHandle({ onOpen }: { onOpen: () => void }) {
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      cleanup.current?.();
    },
    [],
  );

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    let opened = false;
    const controller = new AbortController();

    const finish = () => {
      controller.abort();
      document.body.classList.remove("is-resizing");
      cleanup.current = null;
    };

    const move = (moveEvent: PointerEvent) => {
      if (opened) return;
      if (startX - moveEvent.clientX >= 8) {
        opened = true;
        finish();
        onOpen();
      }
    };

    cleanup.current = finish;
    document.body.classList.add("is-resizing");
    window.addEventListener("pointermove", move, { signal: controller.signal });
    window.addEventListener("pointerup", finish, { signal: controller.signal });
    window.addEventListener("pointercancel", finish, { signal: controller.signal });
    window.addEventListener("blur", finish, { signal: controller.signal });
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Open Now Playing panel"
      title="Drag left to open Now Playing"
      tabIndex={0}
      onPointerDown={startDrag}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" ||
          event.key === " " ||
          event.key === "ArrowLeft"
        ) {
          event.preventDefault();
          onOpen();
        }
      }}
      className="panel-edge-handle group absolute inset-y-0 right-0 z-40 hidden w-2 cursor-col-resize touch-none outline-none lg:block"
    >
      <span className="pointer-events-none absolute right-0 top-1/2 h-16 w-[2px] -translate-y-1/2 rounded-full bg-accent/0 transition-colors duration-200 group-hover:bg-accent/70 group-focus-visible:bg-accent/70" />
    </div>
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest("input, textarea, select") ||
      target.isContentEditable ||
      target.closest("[contenteditable='true']"),
  );
}

/**
 * Layout-independent shortcut identity. Latin layouts keep their event.key
 * letter (so Dvorak/AZERTY mnemonics still work), while non-Latin layouts fall
 * back to the physical code (Russian "а" on KeyF still triggers F). Symbol keys
 * always use the physical code because Russian layouts remap punctuation.
 */
function shortcutId(event: KeyboardEvent): string {
  if (event.code.startsWith("Key")) {
    const key = event.key.toLowerCase();
    return /^[a-z]$/.test(key) ? key : event.code.slice(3).toLowerCase();
  }
  if (event.code === "Slash") return "/";
  if (event.code === "BracketLeft") return "[";
  if (event.code === "BracketRight") return "]";
  if (event.code === "Space") return " ";
  return event.key;
}

export default function App() {
  useRenderProbe("App");
  const view = usePlayerStore((state) => state.view);
  const selectedPlaylistId = usePlayerStore((state) => state.selectedPlaylistId);
  const selectedArtistName = usePlayerStore((state) => state.selectedArtistName);
  const selectedAlbumId = usePlayerStore((state) => state.selectedAlbumId);
  const focusMode = usePlayerStore((state) => state.focusMode);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    readStoredWidth(
      SIDEBAR_WIDTH_KEY,
      SIDEBAR_LIMITS.default,
      SIDEBAR_LIMITS.min,
      SIDEBAR_LIMITS.max,
    ),
  );
  const [rightPanelWidth, setRightPanelWidth] = useState(() =>
    readStoredWidth(
      RIGHT_PANEL_WIDTH_KEY,
      RIGHT_PANEL_LIMITS.default,
      RIGHT_PANEL_LIMITS.min,
      RIGHT_PANEL_LIMITS.max,
    ),
  );
  const [isLeftCollapsed, setIsLeftCollapsed] = useState(() =>
    readStoredBool(LEFT_COLLAPSED_KEY, false),
  );
  const [isRightOpen, setIsRightOpen] = useState(() =>
    readStoredBool(RIGHT_OPEN_KEY, true),
  );
  const [libraryPeek, setLibraryPeek] = useState(false);
  const [resizingPanel, setResizingPanel] = useState<"left" | "right" | null>(null);
  const autoHideLibrary = useLucidSettingsStore((state) => state.autoHideLibrary);
  const lastHardwareNavigation = useRef<{
    direction: "back" | "forward";
    source: "mouse" | "ipc";
    at: number;
  }>({ direction: "back", source: "ipc", at: Number.NEGATIVE_INFINITY });
  const { goBack, goForward } = useNavigation();

  const effectiveSidebarWidth = isLeftCollapsed
    ? SIDEBAR_LIMITS.collapsed
    : sidebarWidth;

  const sidebarRenderWidth = autoHideLibrary
    ? libraryPeek
      ? Math.max(sidebarWidth, 240)
      : 0
    : effectiveSidebarWidth;

  useEffect(() => {
    setLibraryPeek(false);
  }, [autoHideLibrary]);

  useEffect(() => {
    writeStored(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    writeStored(RIGHT_PANEL_WIDTH_KEY, String(rightPanelWidth));
  }, [rightPanelWidth]);

  useEffect(() => {
    writeStored(LEFT_COLLAPSED_KEY, isLeftCollapsed ? "1" : "0");
  }, [isLeftCollapsed]);

  useEffect(() => {
    writeStored(RIGHT_OPEN_KEY, isRightOpen ? "1" : "0");
  }, [isRightOpen]);

  useEffect(() => {
    // Super/workspace switches put Chromium into keyboard modality while the
    // last clicked control still owns focus, so its focus-visible ring stays
    // on screen until the next click. Drop focus from non-text controls when
    // the window goes away, comes back, or the OS key is pressed; inputs keep
    // focus so typing can resume.
    const clearPointerFocus = () => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return;
      if (active.closest("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      active.blur();
    };
    const onVisibilityChange = () => {
      if (document.hidden) clearPointerFocus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "OS") clearPointerFocus();
    };
    window.addEventListener("blur", clearPointerFocus);
    window.addEventListener("focus", clearPointerFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("blur", clearPointerFocus);
      window.removeEventListener("focus", clearPointerFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  const handleSidebarResize = (next: number) => {
    if (next <= SIDEBAR_LIMITS.snap) {
      setIsLeftCollapsed(true);
      return;
    }
    setIsLeftCollapsed(false);
    setSidebarWidth(
      Math.min(SIDEBAR_LIMITS.max, Math.max(SIDEBAR_LIMITS.min, next)),
    );
  };

  const handleRightPanelResize = (next: number) => {
    if (next <= RIGHT_PANEL_LIMITS.snap) {
      setIsRightOpen(false);
      return;
    }
    setIsRightOpen(true);
    setRightPanelWidth(
      Math.min(RIGHT_PANEL_LIMITS.max, Math.max(RIGHT_PANEL_LIMITS.min, next)),
    );
  };

  const isPlayerSurface = view === "player" || view === "karaoke";
  const rightPanelVisible = isRightOpen && isPlayerSurface && !focusMode;

  const openRightPanel = () => {
    const store = usePlayerStore.getState();
    if (store.focusMode) store.toggleFocus();
    if (store.view !== "player" && store.view !== "karaoke") {
      store.setView("player");
    }
    setRightPanelWidth((width) =>
      width < 200 ? RIGHT_PANEL_LIMITS.restore : width,
    );
    setIsRightOpen(true);
  };

  const toggleRightPanel = () => {
    if (rightPanelVisible) {
      setIsRightOpen(false);
      return;
    }
    openRightPanel();
  };

  useEffect(() => {
    void usePlayerStore.getState().init();
    void useSettingsStore.getState().init();
    void useTrackDelayStore.getState().init();
    void usePlaylistStore.getState().init();
    void useSpotifyLikedStore.getState().init();
    void useArtistCacheStore.getState().hydrate();
    void useReleasesStore.getState().init();
    void useDownloadStore.getState().init();
    useLucidSettingsStore.getState().init();
  }, []);

  // The main process intercepts the window close and asks the renderer to
  // send any debounced Spotify like immediately. The ack lets the window
  // close as soon as the final request settles (main also has a timeout).
  useEffect(() => {
    const unlisten = window.electronAPI?.on("app:flush-before-quit", () => {
      void flushPendingLikes(4000).finally(() => {
        void window.electronAPI
          ?.invoke("app:flush-complete")
          .catch(() => undefined);
      });
    });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    const unlisten = window.electronAPI?.on<{
      kind?: "info" | "success" | "error";
      title?: string;
      description?: string;
    }>("toast:push", (payload) => {
      if (!payload?.title) return;
      useToastStore.getState().push({
        kind: payload.kind ?? "info",
        title: payload.title,
        description: payload.description,
      });
    });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void subscribePlayback({
      onPosition: (snapshot) => usePlayerStore.getState().handlePosition(snapshot),
      onEnded: () => usePlayerStore.getState().handleEnded(),
      onScanProgress: (progress) =>
        usePlayerStore.getState().handleScanProgress(progress),
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const offProgress = backend.onDownloadProgress((snapshot) => {
      useDownloadStore.getState().applySnapshot(snapshot);
    });

    const offComplete = backend.onDownloadComplete((payload) => {
      useDownloadStore.getState().applySnapshot(payload.snapshot);
      useReleasesStore.getState().applyFeed(payload.feed);
      void usePlayerStore
        .getState()
        .refreshLibrary()
        .then(() => {
          // The scan that follows a finished download gives the local file a
          // library id; only then can a virtual stream row be swapped to it.
          for (const task of payload.completed) {
            usePlayerStore.getState().adoptDownloadedStream(task);
          }
        });

      for (const task of payload.completed) {
        useToastStore.getState().push({
          kind: "success",
          title: `✓ Downloaded: ${task.artist} - ${task.title} (FLAC)`,
          description: task.message ?? task.source ?? undefined,
        });
      }
      for (const task of payload.failed) {
        useToastStore.getState().push({
          kind: "error",
          title: `Download failed: ${task.artist} - ${task.title}`,
          description: task.message ?? "The downloader could not finish this track.",
        });
      }
    });

    return () => {
      offProgress();
      offComplete();
    };
  }, []);

  useEffect(() => {
    const stepHistory = (direction: "back" | "forward", source: "mouse" | "ipc") => {
      const now = performance.now();
      const last = lastHardwareNavigation.current;
      if (
        last.source !== source &&
        last.direction === direction &&
        now - last.at < 300
      ) {
        return;
      }
      lastHardwareNavigation.current = { direction, source, at: now };
      if (direction === "back") goBack();
      else goForward();
    };

    const handleMouseUp = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        event.stopPropagation();
        stepHistory("back", "mouse");
      } else if (event.button === 4) {
        event.preventDefault();
        event.stopPropagation();
        stepHistory("forward", "mouse");
      }
    };

    const unlistenBack = window.electronAPI?.on("nav:back", () =>
      stepHistory("back", "ipc"),
    );
    const unlistenForward = window.electronAPI?.on("nav:forward", () =>
      stepHistory("forward", "ipc"),
    );

    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mouseup", handleMouseUp);
      unlistenBack?.();
      unlistenForward?.();
    };
  }, [goBack, goForward]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      const store = usePlayerStore.getState();

      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          store.goBack();
          return;
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          store.goForward();
          return;
        }
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        shortcutId(event) === "f"
      ) {
        if (store.view === "player" || store.view === "karaoke") {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent("lyricsplus:lyrics-search"));
        }
        return;
      }

      if (isTypingTarget(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const step = event.shiftKey ? 15_000 : 5_000;
      const shortcut = shortcutId(event);

      switch (shortcut) {
        case " ":
          event.preventDefault();
          void store.togglePlay();
          break;
        case "ArrowLeft":
          event.preventDefault();
          store.seek(store.positionMs - step);
          break;
        case "ArrowRight":
          event.preventDefault();
          store.seek(store.positionMs + step);
          break;
        case "ArrowUp":
          event.preventDefault();
          store.setVolume(store.volume + 0.05);
          break;
        case "ArrowDown":
          event.preventDefault();
          store.setVolume(store.volume - 0.05);
          break;
        case "n":
          void store.next();
          break;
        case "p":
          void store.prev();
          break;
        case "m":
          store.toggleMute();
          break;
        case "f":
          store.toggleFocus();
          break;
        case "q":
          store.toggleQueue();
          break;
        case "l":
          store.setView(store.view === "library" ? "player" : "library");
          break;
        case "/":
          event.preventDefault();
          store.navigate({ type: "search", query: store.search });
          window.dispatchEvent(new CustomEvent("lyricsplus:focus-search"));
          break;
        case "[":
        case "]": {
          if (
            (store.view !== "player" && store.view !== "karaoke") ||
            !store.currentTrack
          ) {
            break;
          }
          event.preventDefault();
          const delta = shortcut === "[" ? -TRACK_DELAY_STEP : TRACK_DELAY_STEP;
          const nextDelay = useTrackDelayStore
            .getState()
            .adjustDelay(store.currentTrack.path, delta);
          announceTrackDelay(nextDelay);
          break;
        }
        case "Escape":
          if (store.queueOpen) store.toggleQueue();
          else if (store.focusMode) store.toggleFocus();
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden text-white">
      <AmbientBackground />
      <SystemIntegrationBridge />
      <DiscoverSkipBridge />
      <TitleBar />

      <div className="lucid-app-content relative z-10 flex min-h-0 flex-1 gap-2 px-3 pb-2">
        {autoHideLibrary && !focusMode && !libraryPeek && (
          <div
            aria-hidden
            onMouseEnter={() => setLibraryPeek(true)}
            className="absolute inset-y-0 left-0 z-40 hidden w-2.5 cursor-e-resize lg:block"
          />
        )}

        <AnimatePresence initial={false}>
          {!focusMode && (
            <motion.div
              key="sidebar"
              initial={{ opacity: 0, width: 0 }}
              animate={{ opacity: 1, width: sidebarRenderWidth }}
              exit={{ opacity: 0, width: 0 }}
              transition={{
                duration: resizingPanel === "left" ? 0 : 0.25,
                ease: [0.2, 0.8, 0.2, 1],
              }}
              onMouseLeave={() => {
                if (autoHideLibrary) setLibraryPeek(false);
              }}
              className="sidebar-shell hidden shrink-0 overflow-hidden lg:flex"
            >
              <div className="sidebar-frame flex h-full w-full flex-col">
                <Sidebar
                  collapsed={autoHideLibrary ? false : isLeftCollapsed}
                  width={sidebarRenderWidth}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {!focusMode && (!autoHideLibrary || libraryPeek) && (
          <PanelResizeHandle
            side="left"
            width={effectiveSidebarWidth}
            min={SIDEBAR_LIMITS.collapsed}
            max={SIDEBAR_LIMITS.max}
            onResize={handleSidebarResize}
            onDraggingChange={(dragging) =>
              setResizingPanel(dragging ? "left" : null)
            }
            className="hidden lg:flex"
          />
        )}

        <main className="lucid-glass-panel glass relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl">
          <AnimatePresence initial={false} mode="sync">
            <motion.div
              key={
                view === "playlist"
                  ? `playlist-${selectedPlaylistId ?? "none"}`
                  : view === "artist"
                    ? `artist-${selectedArtistName ?? "none"}`
                    : view === "album-detail"
                      ? `album-${selectedAlbumId ?? "none"}`
                      : view
              }
              initial={{ opacity: 0, scale: 0.985, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 1.012, y: -6 }}
              transition={{ duration: 0.32, ease: EASE }}
              className="absolute inset-0"
            >
              {view === "artist" ? (
                <ArtistDetailView />
              ) : view === "album-detail" ? (
                <AlbumDetailView />
              ) : view === "playlist" ? (
                <PlaylistView />
              ) : view === "stats" ? (
                <StatsView />
              ) : view === "releases" ? (
                <NewReleasesView />
              ) : view === "discover" ? (
                <DiscoverView />
              ) : view === "search" ? (
                <SearchView />
              ) : view === "library" ? (
                <LibraryView />
              ) : (
                <NowPlayingView />
              )}
            </motion.div>
          </AnimatePresence>
        </main>

        {isPlayerSurface && (
          <>
            {!focusMode &&
              (isRightOpen ? (
                <PanelResizeHandle
                  side="right"
                  width={rightPanelWidth}
                  min={RIGHT_PANEL_LIMITS.min}
                  max={RIGHT_PANEL_LIMITS.max}
                  onResize={handleRightPanelResize}
                  onDraggingChange={(dragging) =>
                    setResizingPanel(dragging ? "right" : null)
                  }
                  className="hidden lg:flex"
                />
              ) : (
                <RightEdgeHandle onOpen={openRightPanel} />
              ))}

            <div
              aria-hidden={!rightPanelVisible}
              data-open={rightPanelVisible ? "true" : "false"}
              data-resizing={resizingPanel === "right" ? "true" : "false"}
              className={cn(
                "now-playing-panel hidden h-full min-w-0 shrink-0 overflow-hidden lg:block",
                !rightPanelVisible && "pointer-events-none",
              )}
              style={{ width: rightPanelVisible ? rightPanelWidth : 0 }}
            >
              <div className="now-playing-panel-content flex h-full min-w-0 flex-col">
                <NowPlayingPanel />
              </div>
            </div>
          </>
        )}
      </div>

      <PlayerBar
        rightPanelOpen={rightPanelVisible}
        onToggleRightPanel={toggleRightPanel}
      />
      <DownloadDrawer />
      <QueuePanel />
      <TrackContextMenu />
      <CoverContextMenu />
      <PlaylistDialog />
      <LucidSettingsDialog />
      <Toaster />
      <WindowResizeHandles />
    </div>
  );
}
