/**
 * THE FINGER, apart from the card that draws it (ported from v4's `agenda-swipe-gesture.ts` and `swipeIntent`, without the compass).
 *
 * - TOUCH ONLY ({@link isTouch}): decided by the gesture's `pointerType`, never by width. A mouse uses the buttons.
 * - NEVER ON A CONTROL ({@link startsOnInteractive}) and never inside a field that is being typed in.
 * - THE DIRECTION LOCKS ONCE, after {@link LOCK_PX} ({@link lockOf}): mostly sideways is a swipe; up or down is the reader
 *   scrolling and is handed to the browser — except a pull DOWN from a body that is already at its top, which is Skip,
 *   and anything from the card's head (it does not scroll).
 * - A DRAG MUST TRAVEL {@link swipeThreshold} to commit: a clear distance, never a flick.
 */

import type { AnswerDirection } from './swipe-rules.ts';

export type Direction = AnswerDirection | 'down';

/** How far a touch travels before its direction is decided, and then kept. */
const LOCK_PX = 10;
const MINIMUM_PX = 96;
const MAXIMUM_PX = 160;

/** Only a finger swipes. */
export const isTouch = (event: { readonly pointerType: string }): boolean => event.pointerType === 'touch';

/** How far a card must travel to commit, for a card this wide. */
export const swipeThreshold = (width: number): number => Math.min(MAXIMUM_PX, Math.max(MINIMUM_PX, width * 0.35));

const INTERACTIVE =
  'a[href], button, input, textarea, select, summary, label, [role="button"], [role="link"], [role="menuitem"], [role="slider"], [contenteditable="true"], [data-deck-no-swipe]';

/** Whether a touch went down on a link, a button, a field or anything else that answers a touch itself. */
/**
 * The head's title is a button (a tap shows the rest of a long title) across the whole row: a finger that pulls from it is pulling the
 * item, and a tap on it still taps, because the card takes the touch only after it has moved.
 */
const HEAD_TITLE = '.fy-ask-head__title';

export const startsOnInteractive = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(HEAD_TITLE) === null && target.closest(INTERACTIVE) !== null;

/** Whether a key pressed at `target` belongs to a field, menu or dialog it is in: then no arrow key is the deck's. */
export const ownsKeys = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="menu"], [role="menuitem"], [role="listbox"], [role="dialog"], [role="slider"]',
    ) !== null);

export type Lock = 'sideways' | 'vertical';

/** A drag within this slope of the horizontal is a swipe, not a scroll: a thumb never travels a straight line. */
const SIDEWAYS_SLOPE = 0.75;

/** Which way a touch that moved `(dx, dy)` is going: `null` while it is under {@link LOCK_PX}, and for a lean up or down until twice that. */
export const lockOf = (dx: number, dy: number): Lock | null => {
  const travel = Math.hypot(dx, dy);
  if (travel < LOCK_PX) return null;
  if (Math.abs(dx) > Math.abs(dy) * SIDEWAYS_SLOPE) return 'sideways';
  return travel < LOCK_PX * 2 ? null : 'vertical';
};

export interface Intent {
  /** The direction the drag reads as, or `null` while it is too small. */
  readonly direction: Direction | null;
  /** 0 → 1 as the drag approaches the threshold. */
  readonly progress: number;
  /** True only past the threshold, toward a direction the card gives. */
  readonly committed: boolean;
}

/** Reads a drag of `(dx, dy)` on a card `width` wide against the directions the card gives (↓ always). */
export const intentOf = (dx: number, dy: number, width: number, gives: ReadonlySet<Direction>): Intent => {
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const distance = horizontal ? Math.abs(dx) : Math.abs(dy);
  if (distance < LOCK_PX) return { direction: null, progress: 0, committed: false };
  const direction: Direction = horizontal ? (dx > 0 ? 'right' : 'left') : dy < 0 ? 'up' : 'down';
  const progress = Math.min(1, distance / swipeThreshold(width));
  return { direction, progress, committed: progress >= 1 && gives.has(direction) };
};
