/**
 * WHERE THE QUOTE BUTTON STANDS, as plain numbers: at the marked words, always on the screen, never over the words' own first
 * line, and on a phone never where the system draws its own menu.
 */

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Air between the button and the words. */
const GAP = 6;
/** Air between the button and the edge of the screen. */
const EDGE = 8;
/** A phone draws a handle under each end of the marked words: the button starts under them. */
const HANDLES = 28;
/** The room a phone needs above the words for its own menu; with less it draws that menu UNDER the words. */
const SYSTEM_MENU = 56;

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high));

/**
 * The button's top left corner. A mouse: over the start of the words, or under their end where the top has no room. A finger:
 * under the end of the words, since the system's menu stands over them; and one menu further down where the top has no
 * room for that menu, because the system then draws it under the words.
 */
export const placeQuoteButton = ({
  first,
  last,
  size,
  view,
  touch,
}: {
  /** The first and the last line of the marked words. */
  readonly first: Box;
  readonly last: Box;
  readonly size: { readonly width: number; readonly height: number };
  /** What can be seen now: a phone's keyboard makes it shorter. */
  readonly view: Box;
  readonly touch: boolean;
}): { readonly left: number; readonly top: number } => {
  const lowest = view.bottom - EDGE - size.height;
  const within = (left: number, top: number) => ({
    left: clamp(left, view.left + EDGE, Math.max(view.left + EDGE, view.right - EDGE - size.width)),
    top: clamp(top, view.top + EDGE, Math.max(view.top + EDGE, lowest)),
  });
  if (touch) {
    const menuUnder = first.top - view.top < SYSTEM_MENU;
    return within((last.left + last.right - size.width) / 2, last.bottom + HANDLES + (menuUnder ? SYSTEM_MENU : 0));
  }
  const over = first.top - GAP - size.height;
  return over < view.top + EDGE ? within(last.left, last.bottom + GAP) : within(first.left, over);
};

/** Whether any of the marked words can be seen in the area that scrolls them. */
export const wordsInView = (first: Box, last: Box, area: Box): boolean =>
  last.bottom > area.top && first.top < area.bottom;
