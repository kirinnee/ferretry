/**
 * WHICH CLASS THE MACHINE STREAM IS IN, AND WHEN IT MAY CHANGE (V-2, PLAN §3.3).
 *
 * The device's link class (clean / A / B) is perf PR 11's `currentLinkClass`, read from Connections' port; this file adds NO
 * threshold of its own. It maps it onto the stream: clean → the clean unit sizes, A and B → the A sizes (the smallest unit).
 * VOICE MODE HAS NO PHONE ENGINE (r11 S3, owner 2026-12-12): a slow link, a bad link and a backlog all end in class A, never in
 * a hand-off to this phone's own speech. Pure: time and readings are given, so a suite drives it without a clock.
 *
 *  - A CLASS CHANGES ONLY ON A FIXED TIMER BOUNDARY ({@link CLASS_SWITCH_MS}), never when a turn ends, so a relay sees streams open
 *    and close on a clock and learns nothing of when the person stopped talking. A turn in flight at a boundary is settled first:
 *    the change waits for the next boundary (declared residual: PLAN privacy table).
 *  - DOWN is quick (the next boundary), UP is slow ({@link REOPEN_AFTER_MS} of a steadily better link), so a link that flaps
 *    does not make the stream flap with it.
 *  - THE BACKLOG TRIGGER (V-8's finding: the detector watches round trips, never throughput, so on a link the stream cannot carry
 *    it hands off only after a minute): units sent minus units the machine has looked at, while it is idle, above ~2 s of audio for
 *    ~5 s means the link is not carrying the stream. clean → A; A stays A.
 */
import { currentLinkClass, type DeviceLinkClass } from '@ferretry/app';
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { CLASS_SWITCH_MS, type LinkClass, REOPEN_AFTER_MS, UNIT_MS } from '../../../contract/index.ts';

export { CLASS_SWITCH_MS, REOPEN_AFTER_MS };

/** The most a class switch waits for the machine to look at the audio already sent (and for a line of its voice to end) before it is given up until the next boundary. */
export const SWITCH_WAIT_MS = 30_000;

/** What a stream can be: a machine stream in a class. */
export type StreamPlace = LinkClass;

/** The class the device's link buys: B takes the smallest unit, the same as A. */
export const placeOf = (link: DeviceLinkClass): StreamPlace => (link === 'clean' ? 'clean' : 'a');

/** The class a stream (voice mode, Talk to test, the reply voice's sample) is opened in. */
export const testClassOf = (link: DeviceLinkClass = currentLinkClass()): LinkClass => placeOf(link);

/**
 * Where the device's link says the stream should be now. The slow-link mode (Connections' detector, or the person's "always on")
 * stays on the machine in class A: a slow link never hands voice mode to this phone.
 */
export const currentPlace = (): StreamPlace =>
  linkModePort().linkMode() === 'saver' ? 'a' : placeOf(currentLinkClass());

/** When a machine stream may change class, where the link says it should be, and the class it opens in: the page's own, which a suite replaces. */
export interface ClassSwitchSource {
  readonly everyMs: number;
  readonly place: () => StreamPlace;
  readonly start: () => LinkClass;
}
export const PAGE_CLASS_SWITCH: ClassSwitchSource = {
  everyMs: CLASS_SWITCH_MS,
  place: currentPlace,
  start: currentPlace,
};

/** Backlog: more than this many units sent and not yet looked at, with the machine idle, is "behind". */
export const BACKLOG_UNITS = Math.round(2_000 / UNIT_MS);
/** ... for this long. */
export const BACKLOG_FOR_MS = 5_000;

/**
 * Watches the gap between units sent and units the machine says it has looked at (`scanned`). `scanned` only moves while no turn
 * is open, so the gap is read only while the machine is idle (`listening`, `muted`); a turn in progress neither starts nor ends
 * the watch's clock beyond pausing it.
 */
export function backlogWatch(): {
  observe(input: {
    readonly nowMs: number;
    readonly sent: number;
    readonly scanned: number | undefined;
    readonly idle: boolean;
  }): boolean;
  reset(): void;
} {
  let since: number | undefined;
  return {
    observe({ nowMs, sent, scanned, idle }) {
      if (!idle || scanned === undefined) return since !== undefined && nowMs - since >= BACKLOG_FOR_MS;
      if (sent - scanned <= BACKLOG_UNITS) {
        since = undefined;
        return false;
      }
      since ??= nowMs;
      return nowMs - since >= BACKLOG_FOR_MS;
    },
    reset() {
      since = undefined;
    },
  };
}

export type Decision =
  | { readonly kind: 'stay' }
  /** Close this stream and open the next in `to`. */
  | { readonly kind: 'switch'; readonly to: LinkClass };

const RANK: Readonly<Record<StreamPlace, number>> = { a: 1, clean: 2 };

export interface BoundaryInput {
  /** Where the link says the stream should be (`currentPlace()`). */
  readonly reading: StreamPlace;
  /** Whether the machine has a turn in flight. */
  readonly turnInFlight: boolean;
  /** The backlog trigger has fired. */
  readonly backlogged: boolean;
}

/**
 * The decisions at each timer boundary. One instance per voice-mode loop (it remembers since when the link has been better than
 * the stream is). `now` is the boundary's time.
 */
export function createLinkSwitch(start: StreamPlace): {
  readonly place: () => StreamPlace;
  boundary(now: number, input: BoundaryInput): Decision;
} {
  let place = start;
  let betterSince: number | undefined;
  return {
    place: () => place,
    boundary(now, input) {
      // A turn in flight settles first: nothing changes at this boundary (the next one asks again).
      if (input.turnInFlight) return { kind: 'stay' };
      const down: StreamPlace | undefined = input.backlogged
        ? place === 'clean'
          ? 'a'
          : undefined
        : RANK[input.reading] < RANK[place]
          ? input.reading
          : undefined;
      if (down !== undefined) {
        betterSince = undefined;
        place = down;
        return { kind: 'switch', to: down };
      }
      // Better than where it is: wait for the better link to hold for REOPEN_AFTER_MS before moving up.
      if (RANK[input.reading] > RANK[place] && !input.backlogged) {
        betterSince ??= now;
        if (now - betterSince >= REOPEN_AFTER_MS) {
          const to = input.reading;
          betterSince = undefined;
          place = to;
          return { kind: 'switch', to };
        }
        return { kind: 'stay' };
      }
      betterSince = undefined;
      return { kind: 'stay' };
    },
  };
}
