import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { CornerDownLeft, Search, X } from "lucide-react";
import type { LyricsMode, LyricLine } from "@/types";
import { activeLineIndex, ensureWordTimings } from "@/lib/lrc";
import { hasRomanizableText, romanizeLines } from "@/lib/romanize";
import {
  buildLyricRows,
  type LyricIntermissionRow,
  type LyricLineRow,
} from "@/lib/intermissions";
import { usePlayerStore } from "@/store/playerStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/store/settingsStore";
import { useTrackDelayStore } from "@/store/trackDelayStore";
import { useSmoothPosition } from "@/hooks/useSmoothPosition";
import { LyricsIntermissionDots } from "@/components/lyrics/LyricsIntermissionDots";
import { LyricsLine } from "@/components/lyrics/LyricsLine";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/cn";


interface LyricsViewerProps {
  mode: LyricsMode;
}

export function LyricsViewer({ mode }: LyricsViewerProps) {
  const lines = usePlayerStore((state) => state.lyrics);
  const seek = usePlayerStore((state) => state.seek);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const lyricsFocus = usePlayerStore((state) => state.lyricsFocus);
  const clearLyricsFocus = usePlayerStore((state) => state.clearLyricsFocus);
  const position = useSmoothPosition(mode !== "unsynced");

  const align = useSettingsStore((state) => state.lyricsAlign);
  const fontSize = useSettingsStore((state) => state.lyricsSize);
  const lyricsWidth = useSettingsStore((state) => state.lyricsWidth);
  const opacity = useSettingsStore((state) => state.lyricsOpacity);
  const animated = useSettingsStore((state) => state.lyricsAnimated);
  const romanization = useSettingsStore((state) => state.lyricsRomanization);
  const globalDelay = useSettingsStore((state) => state.lyricsOffset);
  const trackDelay = useTrackDelayStore((state) =>
    currentTrack ? state.delays[currentTrack.path] ?? 0 : 0,
  );
  const compactMode = useSettingsStore((state) => state.compactMode);
  const compactBefore = useSettingsStore((state) => state.compactBefore);
  const compactAfter = useSettingsStore((state) => state.compactAfter);
  const fadeBlur = useSettingsStore((state) => state.fadeBlur);
  const activeTextColor = useSettingsStore((state) => state.activeTextColor);
  const inactiveTextColor = useSettingsStore((state) => state.inactiveTextColor);

  const containerRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const unsyncedRefs = useRef<(HTMLElement | null)[]>([]);
  const focusTimer = useRef<number | null>(null);
  const lastTrackRef = useRef(currentTrack?.id);
  const intermissionRefs = useRef(new Map<string, HTMLDivElement>());
  const userScrollUntil = useRef(0);
  const scrollTarget = useRef<number | null>(null);
  const browsingTimer = useRef<number | null>(null);
  const [userBrowsing, setUserBrowsing] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusTick, setSearchFocusTick] = useState(0);
  const [query, setQuery] = useState("");
  const [selectedResult, setSelectedResult] = useState(0);
  const [focusedLine, setFocusedLine] = useState<{
    index: number;
    token: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // effectiveDelay = (settings.globalDelay || 0) + (trackCustomDelay || 0)
  // effectiveTime = currentTime - (effectiveDelay / 1000)
  // Positions are in milliseconds here, so the same formula is applied in ms.
  const effectiveDelay = (globalDelay || 0) + (trackDelay || 0);
  const displayPosition = position - effectiveDelay;

  // Karaoke must never depend on the provider supplying word tags. If a line
  // has only a line timestamp, estimate its word timings at render time too.
  const timedLines = useMemo(
    () => (mode === "karaoke" ? ensureWordTimings(lines) : lines),
    [lines, mode],
  );

  // Romanization is asynchronous and optional: the first render keeps the
  // original text, then the lazily imported library replaces it. Latin-only
  // lyrics never load the conversion bundles.
  const [romanizedLines, setRomanizedLines] = useState<{ source: LyricLine[]; lines: LyricLine[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setRomanizedLines(null);
    if (!romanization || !hasRomanizableText(timedLines)) return;
    void romanizeLines(timedLines)
      .then((result) => {
        if (!cancelled) setRomanizedLines({ source: timedLines, lines: result });
      })
      .catch(() => {
        // Keep the original text if a romanizer fails to load.
      });
    return () => {
      cancelled = true;
    };
  }, [timedLines, romanization]);

  const displayLines = romanization && romanizedLines?.source === timedLines
    ? romanizedLines.lines
    : timedLines;

  const rows = useMemo(() => buildLyricRows(displayLines), [displayLines]);

  const activeIndex = useMemo(
    () =>
      mode === "unsynced" ? -1 : activeLineIndex(displayLines, displayPosition),
    [displayLines, displayPosition, mode],
  );
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const activeIntermission = useMemo(() => {
    if (mode === "unsynced") return null;

    // Hard guard: never cover a line while its vocal is still running, even if
    // an intermission row is ever built with a too-early start time.
    const activeLine =
      activeIndex >= 0
        ? rows.find(
            (row): row is LyricLineRow =>
              row.kind === "line" && row.lineIndex === activeIndex,
          )
        : null;
    if (activeLine && displayPosition < activeLine.lineEndMs) return null;

    return (
      rows.find(
        (row): row is LyricIntermissionRow =>
          row.kind === "intermission" &&
          displayPosition >= row.startMs &&
          displayPosition < row.endMs,
      ) ?? null
    );
  }, [rows, displayPosition, mode, activeIndex]);
  const activeIntermissionId = activeIntermission?.id ?? null;
  const activeIntermissionIdRef = useRef(activeIntermissionId);
  activeIntermissionIdRef.current = activeIntermissionId;

  const searchResults = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!searchOpen || !needle) return [] as Array<{ line: LyricLine; index: number }>;
    return displayLines
      .map((line, index) => ({ line, index }))
      .filter((item) => {
        const haystack = item.line.romanizedText
          ? `${item.line.text}\n${item.line.romanizedText}`
          : item.line.text;
        return haystack.toLowerCase().includes(needle);
      });
  }, [displayLines, query, searchOpen]);

  useEffect(() => {
    setSelectedResult(0);
  }, [query]);

  useEffect(() => {
    const openSearch = () => {
      if (displayLines.length === 0) return;
      setSearchOpen(true);
      setSearchFocusTick((tick) => tick + 1);
    };
    window.addEventListener("lyricsplus:lyrics-search", openSearch);
    return () => window.removeEventListener("lyricsplus:lyrics-search", openSearch);
  }, [displayLines.length]);

  // Focus only after the overlay has actually committed, so the input exists
  // even when the open request was dispatched outside React's event system or
  // the next animation frame is throttled.
  useEffect(() => {
    if (!searchOpen) return;
    const input = searchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [searchOpen, searchFocusTick]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
  }, []);

  const revealUnsyncedLine = useCallback(
    (index: number, behavior: ScrollBehavior) => {
      requestAnimationFrame(() => {
        const container = containerRef.current;
        const element = unsyncedRefs.current[index];
        if (!container || !element) return;
        const containerRect = container.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const top =
          container.scrollTop +
          rect.top -
          containerRect.top -
          container.clientHeight / 2 +
          rect.height / 2;
        container.scrollTo({ top: Math.max(0, top), behavior });
      });
    },
    [],
  );

  const focusUnsyncedLine = useCallback(
    (index: number, token = Date.now()) => {
      setFocusedLine({ index, token });
      if (focusTimer.current !== null) window.clearTimeout(focusTimer.current);
      focusTimer.current = window.setTimeout(() => {
        setFocusedLine(null);
        focusTimer.current = null;
      }, 2_600);
      revealUnsyncedLine(index, "smooth");
    },
    [revealUnsyncedLine],
  );

  const jumpToSearchResult = useCallback(
    (line: LyricLine, index: number) => {
      if (mode === "unsynced") {
        focusUnsyncedLine(index);
      } else {
        seek(line.time);
      }
      closeSearch();
    },
    [closeSearch, focusUnsyncedLine, mode, seek],
  );

  /**
   * Keep the active lyrics row vertically centred inside the scroll container.
   * During an instrumental break the intermission row is the focus, so the
   * dots get the same smooth scroll treatment as a lyric line.
   */
  const centerActiveRow = useCallback(
    (
      index: number,
      intermissionId: string | null,
      behavior: ScrollBehavior,
      force = false,
    ) => {
      const container = containerRef.current;
      if (!container || mode === "unsynced") return;
      // While the reader is browsing, playback must not yank the view back.
      // Explicit actions (search jump, resize, track change) pass force.
      if (!force && performance.now() < userScrollUntil.current) return;
      const element = intermissionId
        ? intermissionRefs.current.get(intermissionId)
        : lineRefs.current[index >= 0 ? index : 0];
      if (!element) return;
      const max = Math.max(0, container.scrollHeight - container.clientHeight);
      const top = Math.min(
        max,
        Math.max(
          0,
          element.offsetTop - container.clientHeight / 2 + element.offsetHeight / 2,
        ),
      );
      // Native smooth scroll can emit sub-pixel repeats; ignore no-op writes.
      if (Math.abs(container.scrollTop - top) < 1) return;
      scrollTarget.current = top;
      container.scrollTo({ top, behavior });
    },
    [mode],
  );

  /**
   * User scroll pauses auto-centering and removes the distance blur so the
   * rows being read stay crisp. After the pause the active row is revealed
   * again, matching the reference player's browse-then-resume behavior.
   */
  const handleUserScroll = useCallback(() => {
    // A long smooth seek can outlast a fixed timeout. Only user input
    // should suspend auto-centering during that animation.
    const target = scrollTarget.current;
    if (target !== null) {
      if (Math.abs((containerRef.current?.scrollTop ?? 0) - target) < 1) {
        scrollTarget.current = null;
      }
      return;
    }
    userScrollUntil.current = performance.now() + 2_500;
    setUserBrowsing(true);
    if (browsingTimer.current !== null) {
      window.clearTimeout(browsingTimer.current);
    }
    browsingTimer.current = window.setTimeout(() => {
      browsingTimer.current = null;
      userScrollUntil.current = 0;
      setUserBrowsing(false);
      centerActiveRow(
        activeIndexRef.current,
        activeIntermissionIdRef.current,
        "smooth",
      );
    }, 2_500);
  }, [centerActiveRow]);

  useEffect(
    () => () => {
      if (browsingTimer.current !== null) {
        window.clearTimeout(browsingTimer.current);
        browsingTimer.current = null;
      }
    },
    [],
  );

  // Global lyrics search hands the viewer a line to reveal. Synced results
  // seek to the timestamp; plain-text results scroll to the matching line and
  // pulse it briefly. The target survives the asynchronous lyrics load.
  useEffect(() => {
    if (!lyricsFocus || !currentTrack) return;
    if (String(currentTrack.id) !== String(lyricsFocus.trackId)) return;
    if (displayLines.length === 0) return;

    const needle = lyricsFocus.query.trim().toLocaleLowerCase();
    const targetTime = lyricsFocus.lineTimeMs;
    let index = -1;
    let matchedByTime = false;

    if (targetTime !== null) {
      index = displayLines.findIndex(
        (line) =>
          Math.abs(line.time - targetTime) <= 2 &&
          (!needle || line.text.toLocaleLowerCase().includes(needle)),
      );
      matchedByTime = index >= 0;
    }
    if (index < 0 && needle) {
      index = displayLines.findIndex((line) =>
        line.text.toLocaleLowerCase().includes(needle),
      );
    }
    if (index < 0 && lyricsFocus.lineText) {
      const target = lyricsFocus.lineText.trim().toLocaleLowerCase();
      index = displayLines.findIndex(
        (line) => line.text.trim().toLocaleLowerCase() === target,
      );
    }
    if (index < 0) {
      clearLyricsFocus();
      return;
    }

    if (mode === "unsynced") {
      focusUnsyncedLine(index, lyricsFocus.token);
    } else {
      const line = displayLines[index];
      // playTrack already started at the exact search timestamp. Seeking to it
      // again makes the audio jump twice for no reason.
      const alreadyAtLine = Boolean(lyricsFocus.startedAtLine) && matchedByTime;
      if (!alreadyAtLine && line && line.time > 0) seek(line.time);
      requestAnimationFrame(() => centerActiveRow(index, null, "smooth", true));
    }

    clearLyricsFocus();
  }, [
    centerActiveRow,
    clearLyricsFocus,
    currentTrack,
    displayLines,
    focusUnsyncedLine,
    lyricsFocus,
    mode,
    seek,
  ]);

  useEffect(
    () => () => {
      if (focusTimer.current !== null) window.clearTimeout(focusTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (lastTrackRef.current === currentTrack?.id) return;
    lastTrackRef.current = currentTrack?.id;
    setFocusedLine(null);
  }, [currentTrack?.id]);

  const visibleRows = useMemo(() => {
    if (!compactMode) return rows;
    const anchor = activeIndex >= 0 ? activeIndex : 0;
    const start = Math.max(0, anchor - compactBefore);
    const end = Math.min(displayLines.length - 1, anchor + compactAfter);
    return rows.filter((row) => {
      if (row.kind === "line") {
        return row.lineIndex >= start && row.lineIndex <= end;
      }
      if (row.id === activeIntermissionId) return true;
      return (
        (row.prevLineIndex >= start && row.prevLineIndex <= end) ||
        (row.nextLineIndex >= start && row.nextLineIndex <= end)
      );
    });
  }, [
    rows,
    compactMode,
    compactBefore,
    compactAfter,
    activeIndex,
    displayLines.length,
    activeIntermissionId,
  ]);

  // Keep exact row boxes for centering, wrapping, search and scroll jumps.
  // Only skip painting beyond two viewports, including the blur margin.
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || compactMode || mode === "unsynced" || rows.length < 40) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        entry.target.toggleAttribute("data-distant", !entry.isIntersecting);
      }
    }, { root, rootMargin: "200% 0px" });
    const elements = root.querySelectorAll<HTMLElement>("[data-index]");
    elements.forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      elements.forEach((el) => el.removeAttribute("data-distant"));
    };
  }, [rows, compactMode, mode]);

  const setLineRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const index = Number(element.dataset.index);
    if (Number.isFinite(index)) lineRefs.current[index] = element;
  }, []);

  const setIntermissionRef = useCallback(
    (id: string, element: HTMLDivElement | null) => {
      if (element) intermissionRefs.current.set(id, element);
      else intermissionRefs.current.delete(id);
    },
    [],
  );

  const activeRowKey = activeIntermissionId
    ? `intermission:${activeIntermissionId}`
    : `line:${activeIndex}`;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = () =>
      setSize({ width: container.clientWidth, height: container.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const didCenterRef = useRef(false);
  const fontsCenteredRef = useRef(false);

  // Layout changes (resize, font, alignment) re-center instantly. Animating
  // here would restart the scroll and look like a jump.
  useLayoutEffect(() => {
    lineRefs.current.length = displayLines.length;
    if (mode === "unsynced") return;
    centerActiveRow(
      activeIndexRef.current,
      activeIntermissionIdRef.current,
      "auto",
      true,
    );
  }, [
    displayLines,
    mode,
    size.height,
    size.width,
    fontSize,
    align,
    compactMode,
    compactBefore,
    compactAfter,
    centerActiveRow,
  ]);

  // Playback-driven row changes are the only source of smooth scrolling. This
  // fires when a break starts (line -> dots) and when the next line arrives.
  useLayoutEffect(() => {
    if (mode === "unsynced") return;
    if (!didCenterRef.current) {
      didCenterRef.current = true;
      return;
    }
    centerActiveRow(
      activeIndex,
      activeIntermissionId,
      animated ? "smooth" : "auto",
    );
  }, [
    activeRowKey,
    activeIndex,
    activeIntermissionId,
    animated,
    centerActiveRow,
    mode,
  ]);

  // Fonts load once; re-centre once without hijacking later line changes.
  useEffect(() => {
    if (fontsCenteredRef.current || !document.fonts?.ready) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (cancelled || fontsCenteredRef.current) return;
      fontsCenteredRef.current = true;
      centerActiveRow(
        activeIndexRef.current,
        activeIntermissionIdRef.current,
        "auto",
        true,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [centerActiveRow]);

  const textAlign = align === "center" ? "center" : align === "right" ? "right" : "left";
  // White is the built-in default. Only an explicit user choice should beat
  // the light/dark tokens; otherwise lyrics would stay white in light mode.
  const defaultLyricColor = DEFAULT_SETTINGS.activeTextColor;
  const themeVars = {
    ...(activeTextColor.trim().toLowerCase() === defaultLyricColor
      ? {}
      : { "--lyrics-active": activeTextColor }),
    ...(inactiveTextColor.trim().toLowerCase() === defaultLyricColor
      ? {}
      : { "--lyrics-inactive": inactiveTextColor }),
    // The user setting is the upper bound. Narrow panels scale down from a
    // 735 px reference width, but never below 55% of the chosen size.
    "--lyrics-size-max": `${fontSize}px`,
    "--lyrics-size-scale": String(fontSize / 36),
  } as CSSProperties;

  const searchOverlay = searchOpen ? (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-4">
      <div className="glass pointer-events-auto w-full max-w-[440px] overflow-hidden rounded-2xl border border-white/10 shadow-2xl">
        <div className="flex items-center gap-2 px-3 py-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-white/35" />
          <input
            ref={searchInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSearch();
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const result = searchResults[selectedResult] ?? searchResults[0];
                if (result) jumpToSearchResult(result.line, result.index);
                return;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelectedResult((current) =>
                  searchResults.length === 0
                    ? 0
                    : (current + 1) % searchResults.length,
                );
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedResult((current) =>
                  searchResults.length === 0
                    ? 0
                    : (current - 1 + searchResults.length) % searchResults.length,
                );
              }
            }}
            placeholder="Search lyrics…"
            aria-label="Search lyrics"
            spellCheck={false}
            autoComplete="off"
            className="h-7 min-w-0 flex-1 bg-transparent text-[12.5px] text-white outline-none placeholder:text-white/25"
          />
          {query.trim() && (
            <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[9.5px] font-semibold tabular-nums text-white/40">
              {searchResults.length}
            </span>
          )}
          <button
            type="button"
            onClick={closeSearch}
            aria-label="Close lyrics search"
            className="shrink-0 rounded-md p-1 text-white/30 transition hover:bg-white/[0.06] hover:text-white/75"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {query.trim() ? (
          <div className="max-h-[min(42vh,320px)] overflow-y-auto border-t border-white/[0.06] p-1.5">
            {searchResults.length > 0 ? (
              searchResults.slice(0, 40).map(({ line, index }, resultIndex) => (
                <button
                  key={`${line.time}-${index}`}
                  type="button"
                  onMouseEnter={() => setSelectedResult(resultIndex)}
                  onClick={() => jumpToSearchResult(line, index)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition",
                    resultIndex === selectedResult
                      ? "bg-white/[0.09]"
                      : "hover:bg-white/[0.05]",
                  )}
                >
                  {mode !== "unsynced" && (
                    <span className="mt-px shrink-0 rounded bg-white/[0.06] px-1 py-0.5 text-[9px] font-semibold tabular-nums text-white/35">
                      {formatTime(line.time)}
                    </span>
                  )}
                  <span className="line-clamp-2 min-w-0 flex-1 text-[11.5px] leading-snug text-white/70">
                    {line.text}
                  </span>
                  {resultIndex === selectedResult && (
                    <CornerDownLeft className="mt-0.5 h-3 w-3 shrink-0 text-white/25" />
                  )}
                </button>
              ))
            ) : (
              <p className="px-2 py-4 text-center text-[11px] text-white/30">
                No matching lines in this song.
              </p>
            )}
          </div>
        ) : (
          <div className="border-t border-white/[0.06] px-3 py-2 text-[10px] text-white/25">
            Type a word or phrase. Enter jumps to the first match.
          </div>
        )}
      </div>
    </div>
  ) : null;

  if (mode === "unsynced") {
    return (
      <div className="relative h-full">
        <div
          ref={containerRef}
          className="lyrics-size-context h-full overflow-y-auto px-8 sm:px-12"
          style={{
            ...themeVars,
            opacity,
            maskImage:
              "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)",
            WebkitMaskImage:
              "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)",
          }}
        >
          <div
            className="mx-auto w-full py-10"
            style={{ maxWidth: `${lyricsWidth}px` }}
          >
            {displayLines.map((line, index) => (
              <p
                key={`${line.text}-${index}`}
                ref={(element) => {
                  unsyncedRefs.current[index] = element;
                }}
                className={cn(
                  "lyrics-unsynced-line -mx-3 rounded-xl px-3 py-2 font-lyrics font-medium leading-relaxed transition-colors duration-500",
                  focusedLine?.index === index &&
                    "bg-accent/[0.08] ring-1 ring-inset ring-accent/20",
                )}
                style={{
                  textAlign,
                  animation: animated
                    ? `lyric-plain-enter 400ms cubic-bezier(0.2, 0, 0, 1) ${Math.min(index * 20, 400)}ms backwards`
                    : undefined,
                }}
              >
                {line.romanizedText ?? line.text}
              </p>
            ))}
            {displayLines.length === 0 && (
              <p className="py-20 text-center text-[13px] text-white/30">
                No unsynced lyrics available.
              </p>
            )}
          </div>
        </div>

        {searchOverlay}
      </div>
    );
  }

  return (
    <div className="relative h-full">
      <div
        ref={containerRef}
        className="lyrics-scroll lyrics-size-context relative h-full overflow-y-auto overflow-x-hidden"
        data-user-scrolling={userBrowsing ? "true" : undefined}
        onScroll={handleUserScroll}
        onWheel={() => { scrollTarget.current = null; }}
        onPointerDown={() => { scrollTarget.current = null; }}
        onKeyDown={() => { scrollTarget.current = null; }}
        style={{
          ...themeVars,
          opacity,
          maskImage:
            "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)",
          WebkitMaskImage:
            "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)",
        }}
      >
        <div
          className="mx-auto flex w-full flex-col gap-[28px] px-4 sm:px-8"
          style={{
            maxWidth: `${lyricsWidth}px`,
            paddingTop: size.height / 2,
            paddingBottom: size.height / 2,
          }}
        >
          {visibleRows.map((row) => {
            if (row.kind === "intermission") {
              return (
                <LyricsIntermissionDots
                  key={row.key}
                  innerRef={(element) => setIntermissionRef(row.id, element)}
                  active={row.id === activeIntermissionId}
                  isPlaying={isPlaying}
                  remainingMs={
                    row.id === activeIntermissionId
                      ? Math.max(0, row.endMs - displayPosition)
                      : 0
                  }
                />
              );
            }

            const { line, lineIndex } = row;
            const lineActive =
              lineIndex === activeIndex && !activeIntermission;
            // During an intermission the previous vocal is finished even
            // though it is no longer the "active" row.
            const lineSung =
              lineIndex < activeIndex ||
              (activeIntermission !== null && lineIndex <= activeIndex);
            return (
              <LyricsLine
                key={row.key}
                line={line}
                index={lineIndex}
                active={lineActive}
                sung={lineSung}
                isPlaying={isPlaying}
                distance={activeIndex >= 0 ? Math.abs(lineIndex - activeIndex) : 0}
                positionMs={lineActive ? displayPosition : 0}
                delayMs={effectiveDelay}
                mode={mode}
                onSeek={seek}
                innerRef={setLineRef}
                align={align}
                animated={animated}
                fadeBlur={fadeBlur && !userBrowsing}
                searchQuery={searchOpen ? query : undefined}
              />
            );
          })}
        </div>
      </div>

      {searchOverlay}
    </div>
  );
}
