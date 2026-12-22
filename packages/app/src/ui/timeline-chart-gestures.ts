/**
 * HANDS ON THE TIMELINE CHART: drag a lane to move the window, pinch two fingers to zoom, ctrl/⌘ + wheel to zoom at the
 * pointer. A plain wheel and a vertical swipe are NOT taken (the page scrolls), which is why the lanes ask the browser for
 * `touch-action: pan-y` and the wheel listener only calls `preventDefault` when ctrl or ⌘ is held.
 *
 * The maths is `timeline-chart-model.ts`; this file only reads pointers and hands that maths the numbers.
 */
import { type PointerEvent, type RefObject, useCallback, useEffect, useRef } from 'react';
import {
  panWindow,
  pinchWindow,
  type TimelineWindow,
  windowSpan,
  wheelFactor,
  zoomWindow,
} from './timeline-chart-model.ts';

/** A finger or mouse that moved less than this many pixels is still pressing, not dragging. */
const DRAG_SLOP_PX = 5;
/** Wheel and pinch events closer together than this are one gesture (one step back for Escape). */
const GESTURE_GAP_MS = 500;

export interface GestureInput {
  readonly window: TimelineWindow;
  readonly length: number;
  readonly minSpan: number;
  /** The pixel width of the bars' area. */
  readonly lanePx: number;
  readonly onWindow: (window: TimelineWindow) => void;
  /** A zoom is about to change the window: remember the one on screen so Escape can go back to it. */
  readonly remember: () => void;
}

interface Pinch {
  readonly window: TimelineWindow;
  readonly distance: number;
}

export function useTimelineGestures(area: RefObject<HTMLElement | null>, input: GestureInput) {
  const latest = useRef(input);
  latest.current = input;
  const pointers = useRef(new Map<number, number>());
  const pan = useRef<{ readonly x: number; readonly window: TimelineWindow } | undefined>(undefined);
  const pinch = useRef<Pinch | undefined>(undefined);
  const dragged = useRef(false);
  const lastZoom = useRef(0);

  const fraction = useCallback(
    (clientX: number): number => {
      const box = area.current?.getBoundingClientRect();
      return box === undefined || box.width === 0 ? 0.5 : Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    },
    [area],
  );

  const gap = (): number => {
    const [a, b] = [...pointers.current.values()];
    return a === undefined || b === undefined ? 0 : Math.abs(a - b);
  };

  const rememberOnce = useCallback((): void => {
    const now = Date.now();
    if (now - lastZoom.current > GESTURE_GAP_MS) latest.current.remember();
    lastZoom.current = now;
  }, []);

  useEffect(() => {
    const node = area.current;
    if (node === null) return;
    const wheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { window, length, minSpan, onWindow } = latest.current;
      rememberOnce();
      onWindow(zoomWindow(window, length, wheelFactor(event.deltaY), minSpan, fraction(event.clientX)));
    };
    // Passive listeners cannot stop the browser zooming the whole page, so this one is added by hand.
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [area, fraction, rememberOnce]);

  return {
    /** True while the click that ends a drag or a pinch should be ignored. */
    wasDragged: (): boolean => dragged.current,
    onPointerDown: (event: PointerEvent<HTMLElement>): void => {
      pointers.current.set(event.pointerId, event.clientX);
      dragged.current = false;
      if (pointers.current.size === 2) {
        pinch.current = { window: latest.current.window, distance: gap() };
        pan.current = undefined;
        return;
      }
      pan.current = { x: event.clientX, window: latest.current.window };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>): void => {
      if (!pointers.current.has(event.pointerId)) return;
      pointers.current.set(event.pointerId, event.clientX);
      const { length, minSpan, lanePx, onWindow } = latest.current;
      if (pointers.current.size === 2 && pinch.current !== undefined) {
        const [a, b] = [...pointers.current.values()];
        dragged.current = true;
        rememberOnce();
        onWindow(
          pinchWindow(
            pinch.current.window,
            length,
            pinch.current.distance,
            gap(),
            fraction(((a ?? 0) + (b ?? 0)) / 2),
            minSpan,
          ),
        );
        return;
      }
      const start = pan.current;
      if (start === undefined || (event.pointerType === 'mouse' && event.buttons === 0)) return;
      const moved = event.clientX - start.x;
      if (!dragged.current && Math.abs(moved) < DRAG_SLOP_PX) return;
      dragged.current = true;
      if (lanePx > 0) onWindow(panWindow(start.window, length, (-moved / lanePx) * windowSpan(start.window)));
    },
    onPointerEnd: (event: PointerEvent<HTMLElement>): void => {
      pointers.current.delete(event.pointerId);
      pinch.current = undefined;
      pan.current = undefined;
      // The click that follows a drag arrives after this event; it is dropped by `wasDragged`, then forgotten.
      if (dragged.current) setTimeout(() => (dragged.current = false), 0);
    },
  };
}
