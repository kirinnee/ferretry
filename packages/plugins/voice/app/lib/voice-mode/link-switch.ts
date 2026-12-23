/**
 * WHICH CLASS THE MACHINE STREAM IS IN, AND WHEN IT MAY CHANGE (V-2, PLAN §3.3; owner call 2026-12-20: "the voice keeps changing").
 *
 * A class change REOPENS the stream, and the reply's sound at class A (16 kbps) is a different-sounding voice from clean
 * (32 kbps), so the stream OPENS in one class and STAYS there for the whole call. It steps down once, and never back up:
 *
 *  - The link's class (clean / A / B) is perf PR 11's `currentLinkClass`, read from Connections' port; this file adds NO threshold
 *    of its own. VOICE MODE HAS NO PHONE ENGINE (r11 S3, owner 2026-12-12): a slow link, a bad link and a backlog all end in class
 *    A, never in a hand-off to this phone's own speech. Pure: time and readings are given, so a suite drives it without a clock.
 *  - IT OPENS CLEAN. Only a slow-link mode the person chose for good would open in A, and there is none today (Connections' mode
 *    is always the detector's: no switch forces it), so every call opens clean: a single reading of the detector at the instant
 *    of a (re)open is a flap, not a verdict, and a detector-chosen saver is no choice of the person's.
 *  - IT STEPS DOWN ONLY WHEN THE LINK HAS FAILED TO CARRY the stream for {@link STEP_DOWN_AFTER_MS} without a break: EVERY timer
 *    boundary in that time the detector read worse than clean, or the backlog trigger (units sent minus units the machine has
 *    looked at, while it is idle, above ~2 s of audio for ~5 s) said the stream was not being carried. A boundary that reads
 *    well starts the wait over, and so does one where nothing can be judged: the stream is not ready yet (the clean stream has
 *    not told its state), a turn, the reading or a live line is active, the ferret's own turn is working, or the timer missed a
 *    boundary (a gap past 1.5 intervals). The wait is counted only from the first boundary of a
 *    ready, idle stream; the 2 s backlog alone is never enough.
 *  - A CLASS CHANGES ONLY ON A FIXED TIMER BOUNDARY ({@link CLASS_SWITCH_MS}), never when a turn ends, so a relay sees streams open
 *    and close on a clock and learns nothing of when the person stopped talking. A busy boundary breaks the wait (above), and the
 *    panel then waits for the machine's voice to be silent before it reopens: NEVER MID-REPLY (declared residual: PLAN privacy
 *    table).
 *  - NEVER BACK UP. A call that stepped down says so on screen ({@link SLOW_LINK_NOTE}) and stays in A until it ends.
 */
import { currentLinkClass, type DeviceLinkClass } from '@ferretry/app';
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { CLASS_SWITCH_MS, type LinkClass, STEP_DOWN_AFTER_MS, UNIT_MS } from '../../../contract/index.ts';

export { CLASS_SWITCH_MS, STEP_DOWN_AFTER_MS };

/** What the call says, on the Talk button's status line, once it has stepped down to class A (it never steps back up). */
export const SLOW_LINK_NOTE = 'Slow connection: lower sound quality.';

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

/**
 * The class a voice-mode call OPENS in: clean. The detector's reading at that instant is not asked (it decides nothing until it has
 * held for {@link STEP_DOWN_AFTER_MS}), and `saver` is the detector's own verdict, never a choice of the person's: Connections has
 * no switch that forces it, so no setting of theirs could open a call in A. When one exists, it opens here and nowhere else.
 */
export const openingPlace = (): StreamPlace => 'clean';

/**
 * When a machine stream may change class, where the link says it should be, the class it opens in and how long the link must have
 * failed without a break before it steps down: the page's own, which a suite replaces.
 */
export interface ClassSwitchSource {
  readonly everyMs: number;
  readonly place: () => StreamPlace;
  readonly start: () => LinkClass;
  /** Defaults to {@link STEP_DOWN_AFTER_MS}. */
  readonly downAfterMs?: number;
}
export const PAGE_CLASS_SWITCH: ClassSwitchSource = {
  everyMs: CLASS_SWITCH_MS,
  place: currentPlace,
  start: openingPlace,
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
    /** The machine said it is late with an open turn (its own engine, not the link): that is never a bad connection. */
    readonly behind?: boolean;
  }): boolean;
  reset(): void;
} {
  let since: number | undefined;
  return {
    observe({ nowMs, sent, scanned, idle, behind }) {
      if (behind === true) {
        since = undefined;
        return false;
      }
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
  /** Close this stream and open the next in `to`: only ever class A, once. */
  | { readonly kind: 'switch'; readonly to: LinkClass };

const RANK: Readonly<Record<StreamPlace, number>> = { a: 1, clean: 2 };

export interface BoundaryInput {
  /** Where the link says the stream should be (`currentPlace()`). */
  readonly reading: StreamPlace;
  /** The stream is ready: it has told its state, so the boundary is a reading of the stream itself (not of a stream still opening). */
  readonly ready: boolean;
  /** A turn is in flight, or the machine's voice is sounding (the reading, a live line): nothing can be judged, and nothing may be switched. */
  readonly busy: boolean;
  /** The backlog trigger has fired. */
  readonly backlogged: boolean;
}

/**
 * The decisions at each timer boundary. One instance per voice-mode loop; it remembers since when the link has been failing
 * without a break. `now` is the boundary's time. A stream already in class A never changes, and none ever moves up.
 */
export function createLinkSwitch(
  start: StreamPlace,
  downAfterMs: number = STEP_DOWN_AFTER_MS,
  everyMs: number = CLASS_SWITCH_MS,
): {
  readonly place: () => StreamPlace;
  boundary(now: number, input: BoundaryInput): Decision;
} {
  let place = start;
  let failingSince: number | undefined;
  let lastAt: number | undefined;
  return {
    place: () => place,
    boundary(now, input) {
      // A boundary the timer missed (a hidden tab, a frozen page: the gap passes 1.5 intervals) leaves nothing known about the link in
      // between, so two bad samples either side of it are never one unbroken failure: the wait starts over.
      if (lastAt !== undefined && now - lastAt > everyMs * 1.5) failingSince = undefined;
      lastAt = now;
      if (place === 'a') return { kind: 'stay' };
      // Every boundary of the wait must say the link failed: a stream not ready or busy says nothing, so the wait starts over.
      if (!input.ready || input.busy || (!input.backlogged && RANK[input.reading] >= RANK[place])) {
        failingSince = undefined;
        return { kind: 'stay' };
      }
      failingSince ??= now;
      if (now - failingSince < downAfterMs) return { kind: 'stay' };
      place = 'a';
      failingSince = undefined;
      return { kind: 'switch', to: 'a' };
    },
  };
}
