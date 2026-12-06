/**
 * WHICH KIND OF LINK THIS DEVICE IS ON, AND WHAT THAT BUYS IT.
 *
 * Three classes, named after the bad-network rig's profiles: `clean` (a few ms), `A` (about 800 ms, 256 kbit/s, 3 % loss)
 * and `B` (about 2 s, 64 kbit/s, 10 % loss). The class is read from what Connections already measures and publishes
 * through `linkModePort`: the median round trip of the carrier's own ping, and the slow-link mode. It is re-checked every
 * {@link LINK_CLASS_RECHECK_MS}, so one odd ping cannot flap a deadline; the person's own switch (the mode flipping) takes
 * effect at once.
 *
 * The phone has no throughput meter (the delivery meter is the daemon's, on the far side of the link), so the class is
 * read from the round trip and the mode alone. That is a declared gap, not a hidden one: a fast-ping link that moves
 * almost no bytes reads as `clean` until the mode turns on.
 *
 * {@link LINK_BUDGETS} is the s03 §3.4 table as data: what each class gets. Today the deadline is read (here by
 * `machine-deadline.ts` and the bootstrap reads); rows per page and requests in flight are the numbers the Inbox summary
 * rows and the request session's priority bands take from the same table.
 */
import { linkModePort, type LinkModePort } from '@ferretry/plugin-connections/contract';

export type LinkClass = 'clean' | 'A' | 'B';

/** What one class gets (s03 §3.4). */
export interface LinkBudget {
  /** How long a read may take before it is given up as failed. */
  readonly deadlineMs: number;
  /** Rows in one page of a list. */
  readonly rowsPerPage: number;
  /** Requests on the wire at once. */
  readonly inFlight: number;
}

export const LINK_BUDGETS: Readonly<Record<LinkClass, LinkBudget>> = Object.freeze({
  clean: { deadlineMs: 10_000, rowsPerPage: 50, inFlight: 8 },
  A: { deadlineMs: 30_000, rowsPerPage: 25, inFlight: 4 },
  B: { deadlineMs: 60_000, rowsPerPage: 10, inFlight: 2 },
});

/** A median round trip at or above this is class A (the detector's own "slow" line; rig A is 800 ms). */
export const CLASS_A_RTT_MS = 600;
/** A median round trip at or above this is class B (between rig A's 800 ms and rig B's 2 s). */
export const CLASS_B_RTT_MS = 1_300;
/** How long a class is kept before the link is read again. */
export const LINK_CLASS_RECHECK_MS = 30_000;

/** What the class is read from. */
export interface LinkReading {
  /** Whether Connections says the link is slow (its detector, or the person's "always on"). */
  readonly saver: boolean;
  /** The median of the newest round trips, or `undefined` where none is fresh. */
  readonly medianRttMs: number | undefined;
}

/**
 * The class of one reading. Pure: B by round trip alone, A by round trip or the slow-link mode, otherwise clean. A link
 * with no round trip yet (a cold open: no ping has come back) is A, not clean: its first reads must not be cut at the
 * clean deadline on a link that turns out to be bad, and A's 30 s costs a clean link nothing (its reads answer at once).
 */
export const classOfLink = ({ saver, medianRttMs }: LinkReading): LinkClass => {
  if (medianRttMs === undefined) return 'A';
  if (medianRttMs >= CLASS_B_RTT_MS) return 'B';
  if (saver || medianRttMs >= CLASS_A_RTT_MS) return 'A';
  return 'clean';
};

/** The reading the document's link mode port gives now. */
export const readLinkPort = (port: LinkModePort = linkModePort()): LinkReading => ({
  saver: port.linkMode() === 'saver',
  medianRttMs: port.medianRttMs?.(),
});

/**
 * A reader of the class that holds it for {@link LINK_CLASS_RECHECK_MS}. Read again at once when the slow-link mode
 * flips, because that is the person's own switch (or the detector having made up its mind).
 */
export const linkClassReader = (
  read: () => LinkReading = readLinkPort,
  now: () => number = Date.now,
): (() => LinkClass) => {
  let held:
    | { readonly class: LinkClass; readonly saver: boolean; readonly measured: boolean; readonly at: number }
    | undefined;
  return () => {
    const at = now();
    const reading = read();
    // An unmeasured reading is never held: the first ping coming back must change the class at once, not 30 s later.
    const keep =
      held !== undefined &&
      held.measured &&
      at >= held.at &&
      at - held.at < LINK_CLASS_RECHECK_MS &&
      reading.saver === held.saver;
    if (held !== undefined && keep) return held.class;
    held = {
      class: classOfLink(reading),
      saver: reading.saver,
      measured: reading.medianRttMs !== undefined,
      at,
    };
    return held.class;
  };
};

/** This device's class now: the device has one link, so one reader. */
export const currentLinkClass: () => LinkClass = linkClassReader();

/** What this device's link buys it now. */
export const currentLinkBudget = (): LinkBudget => LINK_BUDGETS[currentLinkClass()];
