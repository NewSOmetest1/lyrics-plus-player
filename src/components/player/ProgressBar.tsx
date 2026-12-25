import { useLayoutEffect, useRef, useState } from "react";
import { onPlaybackFrame } from "@/hooks/useSmoothPosition";
import { usePlayerStore } from "@/store/playerStore";
import { cn } from "@/lib/cn";
import { formatTime } from "@/lib/format";

interface ProgressBarProps {
  positionMs: number;
  durationMs: number;
  onSeek: (positionMs: number) => void;
  compact?: boolean;
}

export function ProgressBar({
  positionMs,
  durationMs,
  onSeek,
  compact = false,
}: ProgressBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; ms: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const duration = Math.max(durationMs, 1);
  const percent = Math.min(100, Math.max(0, (positionMs / duration) * 100));

  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const playing = usePlayerStore((state) => state.isPlaying);
  const staticPercent = playing && !dragging ? null : percent;

  useLayoutEffect(() => {
    const fill = fillRef.current;
    const thumb = thumbRef.current;
    if (!fill || !thumb) return;
    if (staticPercent !== null) {
      fill.style.transform = "";
      thumb.style.transform = "";
      return;
    }

    const draw = (position: number) => {
      const value = Math.min(100, Math.max(0, position / duration * 100));
      fill.style.transform = `translateX(${value - 100}%)`;
      thumb.style.transform = `translateX(${value}%)`;
    };
    draw(usePlayerStore.getState().positionMs);
    return onPlaybackFrame((_, position) => draw(position));
  }, [duration, staticPercent]);

  const compute = (clientX: number) => {
    const element = barRef.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return { ratio, ms: ratio * durationMs, x: ratio * rect.width };
  };

  return (
    <div className="flex w-full items-center gap-2.5">
      <span className="lucid-player-time w-10 shrink-0 text-right font-mono text-[11px] leading-none tabular-nums text-white/60">
        {formatTime(positionMs)}
      </span>

      <div
        ref={barRef}
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs)}
        aria-valuenow={Math.round(positionMs)}
        tabIndex={0}
        className={cn(
          "lucid-progress group/progress relative flex-1 cursor-pointer touch-none outline-none focus-visible:ring-1 focus-visible:ring-accent/60",
          compact ? "h-2" : "h-4",
        )}
        onPointerDown={(event) => {
          event.preventDefault();
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
          const point = compute(event.clientX);
          if (point) {
            setHover({ x: point.x, ms: point.ms });
            onSeek(point.ms);
          }
        }}
        onPointerMove={(event) => {
          const point = compute(event.clientX);
          if (!point) return;
          setHover({ x: point.x, ms: point.ms });
          if (dragging) onSeek(point.ms);
        }}
        onPointerUp={(event) => {
          setDragging(false);
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={() => setDragging(false)}
        onPointerLeave={() => {
          if (!dragging) setHover(null);
        }}
      >
        <div className="lucid-progress-track absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 overflow-hidden rounded-[2px]">
          <div
            className="lucid-progress-fill h-full rounded-[2px]"
            ref={fillRef}
            style={{ width: staticPercent === null ? undefined : `${staticPercent}%` }}
          />
        </div>

        <div
          ref={thumbRef}
          className="pointer-events-none absolute inset-x-0 top-1/2"
          style={{ left: staticPercent === null ? undefined : `${staticPercent}%` }}
        >
          <div className="absolute -translate-x-1/2 -translate-y-1/2">
            <div className="lucid-progress-thumb" />
          </div>
        </div>

        {hover && (
          <div
            className="pointer-events-none absolute bottom-full z-20 mb-1 -translate-x-1/2 rounded-md border border-white/10 bg-[#18181f]/95 px-2 py-1 text-[9.5px] font-semibold tabular-nums text-white/85 shadow-xl backdrop-blur"
            style={{ left: `${hover.x}px` }}
          >
            {formatTime(hover.ms)}
            <span className="absolute -bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-b border-r border-white/10 bg-[#18181f]" />
          </div>
        )}
      </div>

      <span className="lucid-player-time w-10 shrink-0 font-mono text-[11px] leading-none tabular-nums text-white/60">
        {formatTime(durationMs)}
      </span>
    </div>
  );
}
