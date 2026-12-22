/** PURE RULES for the tab row's sideways scrolling: which edges have more tabs, and when a wheel turn should scroll the row. */

interface Extent {
  readonly scrollLeft: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
}
/** Sub-pixel slack: a row scrolled to within one pixel of an end counts as at that end. */
const SLACK = 1;

/** Which edges hide more tabs. An un-overflowing row has neither. */
export function scrollEdges(row: Extent): { readonly start: boolean; readonly end: boolean } {
  const max = row.scrollWidth - row.clientWidth;
  if (max <= SLACK) return { start: false, end: false };
  return { start: row.scrollLeft > SLACK, end: row.scrollLeft < max - SLACK };
}

interface WheelFacts {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}
/**
 * How far a wheel turn moves the row sideways, or `null` to leave it alone: a pinch-zoom (ctrl), a sideways or diagonal-sideways
 * gesture (the trackpad already scrolls the row), a row with nothing to scroll, and a row already at the end the wheel is pushing
 * toward (so the page scrolls on).
 */
export function wheelScrollDelta(wheel: WheelFacts, row: Extent): number | null {
  if (wheel.ctrlKey || wheel.deltaY === 0 || Math.abs(wheel.deltaX) >= Math.abs(wheel.deltaY)) return null;
  const max = row.scrollWidth - row.clientWidth;
  if (max <= SLACK) return null;
  if (wheel.deltaY > 0 ? row.scrollLeft >= max - SLACK : row.scrollLeft <= SLACK) return null;
  const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? row.clientWidth : 1;
  return wheel.deltaY * unit;
}

/** One press of an edge arrow: about 80% of the row's width, toward the start (`-1`) or the end (`1`). */
export const arrowScrollBy = (direction: -1 | 1, clientWidth: number): number =>
  direction * Math.round(clientWidth * 0.8);
