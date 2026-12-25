import { backend } from "@/lib/api";
import { usePlayerStore } from "@/store/playerStore";

// React only needs the transport updates. Moving elements sample the active
// media clock on a shared frame, including while buffering or crossfading.
export function useSmoothPosition(enabled: boolean): number {
  return usePlayerStore((state) => enabled ? state.positionMs : 0);
}

type Frame = (now: number, positionMs: number) => void;
const listeners = new Set<Frame>();
let pending: number | null = null;

function draw(now: number) {
  pending = null;
  const { currentTrack, isPlaying, positionMs, durationMs } = usePlayerStore.getState();
  const actual = currentTrack && isPlaying ? backend.visualPosition(currentTrack.path) : null;
  const position = Math.max(0, Math.min(actual ?? positionMs, durationMs || Infinity));
  for (const listener of listeners) listener(now, position);
  if (listeners.size && pending === null) pending = requestAnimationFrame(draw);
}

export function onPlaybackFrame(listener: Frame): () => void {
  listeners.add(listener);
  if (pending === null) pending = requestAnimationFrame(draw);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && pending !== null) {
      cancelAnimationFrame(pending);
      pending = null;
    }
  };
}
