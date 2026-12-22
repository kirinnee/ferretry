import { GESTURE_MS, LONG_PRESS_MS, TAP_SLOP_PIXELS } from '../../contract/index.ts';

/**
 * ONE FINGER, AS THE DRIVERS KNOW IT. The app sends `down` / `move` / `up` for pointers 0 to 9; both drivers can only tap (with a
 * hold), or swipe from one point to another over a time. So pointer 0 is followed from `down` to `up`:
 *   - it never wandered past {@link TAP_SLOP_PIXELS} from where it went down and was lifted quickly: a TAP at the down point;
 *   - the same but held at least {@link LONG_PRESS_MS}: a LONG PRESS at the down point for the time it was held;
 *   - otherwise a SWIPE from the down point to the lift point, taking the real time, held to what a driver accepts.
 * Other pointers are ignored (pinch is a declared gap). A `down` that is never lifted is forgotten after {@link STALE_MS}, so a
 * finger that went away cannot turn the next touch into a swipe across the afternoon.
 */
export type Gesture =
  | { readonly kind: 'tap'; readonly x: number; readonly y: number }
  | { readonly kind: 'long'; readonly x: number; readonly y: number; readonly ms: number }
  | {
      readonly kind: 'swipe';
      readonly from: readonly [number, number];
      readonly to: readonly [number, number];
      readonly ms: number;
    };

const STALE_MS = 15_000;
const clampMs = (ms: number): number => Math.min(GESTURE_MS.max, Math.max(GESTURE_MS.min, Math.round(ms)));

export class FingerTracker {
  #down: { x: number; y: number; at: number; wandered: number } | undefined;

  constructor(private readonly now: () => number) {}

  touch(action: 'down' | 'move' | 'up', pointer: number, x: number, y: number): Gesture | undefined {
    if (pointer !== 0) return undefined;
    const at = this.now();
    if (action === 'down') {
      this.#down = { x, y, at, wandered: 0 };
      return undefined;
    }
    const down = this.#down;
    if (down === undefined) return undefined;
    if (at - down.at > STALE_MS) {
      this.#down = undefined;
      return undefined;
    }
    down.wandered = Math.max(down.wandered, Math.hypot(x - down.x, y - down.y));
    if (action === 'move') return undefined;
    this.#down = undefined;
    const held = at - down.at;
    if (down.wandered <= TAP_SLOP_PIXELS) {
      return held >= LONG_PRESS_MS
        ? { kind: 'long', x: down.x, y: down.y, ms: clampMs(held) }
        : { kind: 'tap', x: down.x, y: down.y };
    }
    return { kind: 'swipe', from: [down.x, down.y], to: [x, y], ms: clampMs(held) };
  }

  /** Forgets a finger that is down (the phone closed, the link ended). */
  reset(): void {
    this.#down = undefined;
  }
}
