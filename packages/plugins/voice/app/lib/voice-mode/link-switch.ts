/**
 * WHICH CLASS THE MACHINE STREAM IS IN, AND WHEN IT MAY CHANGE (V-2, PLAN §3.3).
 *
 * The device's link class (clean / A / B) is perf PR 11's `currentLinkClass`, read from Connections' port; this file adds NO
 * threshold of its own. It maps it onto the stream: clean → the clean unit sizes, A → the A sizes, B → no machine stream (the
 * phone's own engine). Pure: time and readings are given, so a suite drives it without a clock.
 *
 *  - A CLASS CHANGES ONLY ON A FIXED TIMER BOUNDARY ({@link CLASS_SWITCH_MS}), never when a turn ends, so a relay sees streams open
 *    and close on a clock and learns nothing of when the person stopped talking. A turn in flight at a boundary is settled first:
 *    the change waits for the next boundary (declared residual: PLAN privacy table).
 *  - DOWN is quick (the next boundary), UP is slow ({@link REOPEN_AFTER_MS} of a steadily better link), so a link that flaps
 *    does not make the stream flap with it. B → A reopens the machine stream after 60 s.
 *  - THE BACKLOG TRIGGER (V-8's finding: the detector watches round trips, never throughput, so on a link the stream cannot carry
 *    it hands off only after a minute): units sent minus units the machine has looked at, while it is idle, above ~2 s of audio for
 *    ~5 s means the link is not carrying the stream. clean → A, and A → the phone.
 */
import { currentLinkClass, type DeviceLinkClass } from '@ferretry/app';
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { CLASS_SWITCH_MS, type LinkClass, REOPEN_AFTER_MS, UNIT_MS } from '../../../contract/index.ts';

export { CLASS_SWITCH_MS, REOPEN_AFTER_MS };

/** What a stream can be: a machine stream in a class, or no machine stream at all. */
export type StreamPlace = LinkClass | 'phone';

/** The stream place the device's link class buys: B has no machine stream. */
export const placeOf = (link: DeviceLinkClass): StreamPlace =>
  link === 'clean' ? 'clean' : link === 'A' ? 'a' : 'phone';

/** The class a stream with no phone behind it (Talk to test, the reply voice's sample) is opened in: B takes the smallest unit. */
export const testClassOf = (link: DeviceLinkClass = currentLinkClass()): LinkClass => {
  const place = placeOf(link);
  return place === 'phone' ? 'a' : place;
};

/**
 * Where the device's link says the stream should be now. The slow-link mode (Connections' detector, or the person's "always on")
 * is the phone: a stream is never opened or kept against it.
 */
export const currentPlace = (): StreamPlace =>
  linkModePort().linkMode() === 'saver' ? 'phone' : placeOf(currentLinkClass());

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
  | { readonly kind: 'switch'; readonly to: LinkClass }
  /** Hand the loop to the phone's own engine. */
  | { readonly kind: 'phone' }
  /** Leave the phone: open the machine stream in `to`. */
  | { readonly kind: 'reopen'; readonly to: LinkClass };

const RANK: Readonly<Record<StreamPlace, number>> = { phone: 0, a: 1, clean: 2 };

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
      const down = input.backlogged
        ? place === 'clean'
          ? 'a'
          : place === 'a'
            ? 'phone'
            : undefined
        : RANK[input.reading] < RANK[place]
          ? input.reading
          : undefined;
      if (down !== undefined) {
        betterSince = undefined;
        place = down;
        return down === 'phone' ? { kind: 'phone' } : { kind: 'switch', to: down };
      }
      // Better than where it is: wait for the better link to hold for REOPEN_AFTER_MS before moving up.
      if (RANK[input.reading] > RANK[place] && !input.backlogged) {
        betterSince ??= now;
        if (now - betterSince >= REOPEN_AFTER_MS) {
          const to = input.reading as LinkClass;
          const was = place;
          betterSince = undefined;
          place = to;
          return was === 'phone' ? { kind: 'reopen', to } : { kind: 'switch', to };
        }
        return { kind: 'stay' };
      }
      betterSince = undefined;
      return { kind: 'stay' };
    },
  };
}
