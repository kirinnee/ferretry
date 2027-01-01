/**
 * WHICH SHAPE THE SIDEBAR IS ALLOWED TO TAKE, from the viewport alone. Ported
 * from kteam `ui/src/hooks/useLayoutMode.ts`.
 *
 * Three regimes, and the point of computing them here is that the preference
 * ("I collapsed it") and the constraint ("there is no room for it") are
 * different facts and must not be stored in the same boolean:
 *
 *   drawer  < 768px   no room for any permanent column. The sidebar is an
 *                     overlay the reader opens deliberately.
 *   rail    < 1100px  room for a 48px rail only. The expanded preference is
 *                     IGNORED here rather than overwritten — widening the
 *                     window brings the reader's expanded sidebar back.
 *   full    >= 1100px the reader's own choice applies (expanded or rail).
 *
 * `matchMedia` rather than a resize listener: the browser fires it on the
 * crossing, not on every intermediate pixel of a drag.
 */

import { useSyncExternalStore } from 'react';

export type LayoutMode = 'drawer' | 'rail' | 'full';

/** Below this a permanent column of any width steals too much of the content. */
export const DRAWER_MAX = 768;
/** Below this an EXPANDED sidebar squeezes the main pane; a rail still fits. */
export const RAIL_MAX = 1100;

/** The regime a given viewport width is in. Pure, so it tests without a DOM. */
export const layoutModeForWidth = (width: number): LayoutMode => {
  if (width < DRAWER_MAX) return 'drawer';
  if (width < RAIL_MAX) return 'rail';
  return 'full';
};

const readLayoutMode = (): LayoutMode =>
  typeof window === 'undefined' ? 'full' : layoutModeForWidth(window.innerWidth);

/**
 * ONE ANSWER FOR THE WHOLE WINDOW, read when the first component asks and again only on a crossing. To say how wide a window is, a browser lays the
 * page out first; every component that read the width itself at its mount made a page that had just been drawn be laid out once more.
 */
const listeners = new Set<() => void>();
let known: LayoutMode | undefined;
let leave: (() => void) | undefined;

const crossed = (): void => {
  const mode = readLayoutMode();
  if (mode === known) return;
  known = mode;
  for (const listener of [...listeners]) listener();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (leave === undefined && typeof window !== 'undefined' && window.matchMedia) {
    const queries = [
      window.matchMedia(`(max-width: ${DRAWER_MAX - 1}px)`),
      window.matchMedia(`(max-width: ${RAIL_MAX - 1}px)`),
    ];
    for (const query of queries) query.addEventListener('change', crossed);
    leave = () => {
      for (const query of queries) query.removeEventListener('change', crossed);
    };
    // A window whose size was restored since the first read.
    crossed();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    leave?.();
    leave = undefined;
    known = undefined;
  };
};

const current = (): LayoutMode => {
  // Without a crossing to be told of, nothing is kept: each look is a read.
  if (leave === undefined) return readLayoutMode();
  known ??= readLayoutMode();
  return known;
};

export const useLayoutMode = (): LayoutMode => useSyncExternalStore(subscribe, current, () => 'full');
