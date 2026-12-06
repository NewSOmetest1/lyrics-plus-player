import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

/** Pixels the pointer may travel before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 5;

interface DragState {
  active: boolean;
  startX: number;
  startScrollLeft: number;
  moved: boolean;
  /** Blocks the click that follows a drag release. */
  suppressClick: boolean;
}

const EMPTY_DRAG: DragState = {
  active: false,
  startX: 0,
  startScrollLeft: 0,
  moved: false,
  suppressClick: false,
};

/**
 * Mouse drag-to-scroll for a horizontal rail.
 *
 * A press becomes a drag after 5 px. Once that happens the click on the card
 * under the pointer is swallowed, so a swipe never opens an artist page or
 * starts playback by accident. The hook is mouse-only: touch and trackpads
 * keep their native horizontal scrolling.
 */
export function useDragScroll<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T | null>(null);
  const drag = useRef<DragState>({ ...EMPTY_DRAG });
  const [dragging, setDragging] = useState(false);
  const [edges, setEdges] = useState({ left: false, right: false });

  const updateEdges = useCallback(() => {
    const container = ref.current;
    if (!container) return;
    const left = container.scrollLeft > 4;
    const right =
      container.scrollLeft + container.clientWidth <
      container.scrollWidth - 4;
    setEdges((previous) =>
      previous.left === left && previous.right === right
        ? previous
        : { left, right },
    );
  }, []);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    updateEdges();

    container.addEventListener("scroll", updateEdges, { passive: true });
    window.addEventListener("resize", updateEdges);

    // The container size and the card list both change the scrollable
    // range; observe both so the edge fades never go stale.
    const resizeObserver = new ResizeObserver(updateEdges);
    resizeObserver.observe(container);
    const mutationObserver = new MutationObserver(updateEdges);
    mutationObserver.observe(container, { childList: true, subtree: true });

    return () => {
      container.removeEventListener("scroll", updateEdges);
      window.removeEventListener("resize", updateEdges);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [updateEdges]);

  const endDrag = useCallback(() => {
    const state = drag.current;
    if (!state.active) return;
    state.active = false;
    if (state.moved) state.suppressClick = true;
    setDragging(false);
  }, []);

  useEffect(() => {
    if (!dragging) return;

    const handleMove = (event: globalThis.MouseEvent) => {
      const container = ref.current;
      const state = drag.current;
      if (!container || !state.active) return;
      // A release outside the window can miss `mouseup`; stop on the next
      // move with no left button held.
      if ((event.buttons & 1) === 0) {
        endDrag();
        return;
      }
      const deltaX = event.clientX - state.startX;
      if (Math.abs(deltaX) <= DRAG_THRESHOLD_PX) return;
      state.moved = true;
      container.scrollLeft = state.startScrollLeft - deltaX;
    };
    const handleUp = () => endDrag();
    const handleBlur = () => endDrag();

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [dragging, endDrag]);

  const onMouseDown = useCallback((event: ReactMouseEvent<T>) => {
    if (event.button !== 0) return;
    const container = ref.current;
    if (!container) return;
    drag.current = {
      active: true,
      startX: event.clientX,
      startScrollLeft: container.scrollLeft,
      moved: false,
      suppressClick: false,
    };
    setDragging(true);
  }, []);

  const onClickCapture = useCallback((event: ReactMouseEvent<T>) => {
    if (!drag.current.suppressClick) return;
    event.preventDefault();
    event.stopPropagation();
    drag.current.suppressClick = false;
  }, []);

  const onDragStart = useCallback((event: ReactDragEvent<T>) => {
    event.preventDefault();
  }, []);

  return {
    ref,
    dragging,
    canScrollLeft: edges.left,
    canScrollRight: edges.right,
    onMouseDown,
    onClickCapture,
    onDragStart,
  };
}
