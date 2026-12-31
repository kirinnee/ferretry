/**
 * THE TIME ANIMATIONS MAY TAKE OF THE PAGE. Durian lays an animation out on the page's own thread, every step of it at once: a few hundredths of a
 * second for what a ferret writes, up to a second for one that is built to be slow, and a text of strangers may hold many. So the time that
 * drawing really took is counted: {@link CAPACITY_MS} at once, filled again at a tenth of the time that passes. An animation that finds no room
 * left is a button, and a press draws it.
 */
const CAPACITY_MS = 1_500;
const REFILL = 0.1;

export interface AnimationRoom {
  /** Whether there is room to draw one more now. */
  readonly free: () => boolean;
  /** Counts what a drawing took. */
  readonly took: (ms: number) => void;
}

export function animationRoom(now: () => number = () => performance.now()): AnimationRoom {
  let left = CAPACITY_MS;
  let at = now();
  const fill = (): void => {
    const time = now();
    left = Math.min(CAPACITY_MS, left + (time - at) * REFILL);
    at = time;
  };
  return {
    free: () => {
      fill();
      return left > 0;
    },
    took: ms => {
      fill();
      left -= ms;
    },
  };
}
