/**
 * TWO FINGERS ON THE TREE: zoom with the spread, move with the midpoint. One finger moves the tree on its own (the canvas reads
 * that itself); this is only ever the step between two pairs of touches. Pure, so the arithmetic is a unit test.
 */
export interface Point {
  readonly x: number;
  readonly y: number;
}
export type Pair = readonly [Point, Point];

export interface TwoFingerStep {
  /** How far the midpoint moved. */
  readonly dx: number;
  readonly dy: number;
  /** The new spread over the old, so 1 is "no zoom"; 1 when the fingers started on one point. */
  readonly factor: number;
  /** The new midpoint, the point the zoom holds still. */
  readonly anchor: Point;
}

const middle = ([a, b]: Pair): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const spread = ([a, b]: Pair): number => Math.hypot(a.x - b.x, a.y - b.y);

export const twoFingerStep = (before: Pair, after: Pair): TwoFingerStep => {
  const from = middle(before);
  const anchor = middle(after);
  const was = spread(before);
  return { dx: anchor.x - from.x, dy: anchor.y - from.y, factor: was === 0 ? 1 : spread(after) / was, anchor };
};

/** How far a press may move (px) and still be a press: more is a drag, and a drag is never a click. */
export const DRAG_SLOP = 4;
export const isDrag = (from: Point, to: Point): boolean => Math.hypot(to.x - from.x, to.y - from.y) > DRAG_SLOP;
