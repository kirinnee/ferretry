/**
 * THE FINGER, apart from the card that draws it. A swipe never answers: left is Skip, right is Later.
 *
 * - TOUCH ONLY ({@link isTouch}): decided by the gesture's `pointerType`, never by width. A mouse uses the buttons.
 * - NEVER ON A CONTROL ({@link startsOnInteractive}) and never inside a field that is being typed in.
 * - THE DIRECTION LOCKS ONCE, after {@link LOCK_PX} ({@link lockOf}): mostly sideways is a swipe; up or down is the reader
 *   scrolling and is handed to the browser. Nothing pulls down.
 * - A DRAG MUST TRAVEL {@link swipeThreshold} to commit: a clear distance, never a flick.
 */

export type Direction = 'left' | 'right';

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
export const startsOnInteractive = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(INTERACTIVE) !== null;

/** Whether a key pressed at `target` belongs to a field, menu or dialog it is in: then no arrow key is the deck's. */
export const ownsKeys = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="menu"], [role="menuitem"], [role="listbox"], [role="dialog"], [role="slider"]',
    ) !== null);

/** A drag within this slope of the horizontal is a swipe, not a scroll: a thumb never travels a straight line. */
const SIDEWAYS_SLOPE = 0.75;

/** `'sideways'` once a touch that moved `(dx, dy)` is a swipe, `'scroll'` once it is the reader scrolling, `null` while it is too small. */
export const lockOf = (dx: number, dy: number): 'sideways' | 'scroll' | null => {
  if (Math.hypot(dx, dy) < LOCK_PX) return null;
  return Math.abs(dx) > Math.abs(dy) * SIDEWAYS_SLOPE ? 'sideways' : 'scroll';
};

/** The arrow keys of a wide screen: ← Skip, → Later. */
export const directionOfKey = (key: string): Direction | undefined =>
  key === 'ArrowLeft' ? 'left' : key === 'ArrowRight' ? 'right' : undefined;

/** How far toward committing a sideways drag of `dx` is, 0 → 1. */
export const progressOf = (dx: number, width: number): number => Math.min(1, Math.abs(dx) / swipeThreshold(width));
