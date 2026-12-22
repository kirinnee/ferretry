/**
 * TWO FINGERS ON THE TREE: pan with the midpoint, zoom with the spread. One finger is never read here — it is the page's
 * own scroll — so the step is only ever between two pairs of touches. Pure, so the arithmetic is a unit test.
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

/**
 * THE ONE RULE FOR WHAT A TOUCH ON THE CANVAS IS. A finger belongs to the canvas, to be tracked for the two-finger gesture AND
 * to have its moves claimed from the browser, wherever it lands on it — on the empty canvas or on a ferret's card — except on a
 * control (the zoom and fit buttons), which only a tap may use. Tracking and claiming both ask this, so they can never disagree:
 * the page cannot lose a gesture that nothing is following.
 */
export const isCanvasTouch = (target: EventTarget | null): boolean =>
  typeof (target as Element | null)?.closest !== 'function' ||
  (target as Element).closest('[data-pack-control]') === null;

/** Whether a `touchmove` is the canvas's to claim: two or more fingers down, every one of them a canvas touch. */
export const claimsTouches = (touches: ArrayLike<{ readonly target?: EventTarget | null }>): boolean =>
  touches.length >= 2 && Array.from(touches).every(touch => isCanvasTouch(touch.target ?? null));

/** How long after a two-finger gesture a tap on a card is taken to be its tail (the click a lifting finger can make), in ms. */
export const GESTURE_TAIL_MS = 350;
