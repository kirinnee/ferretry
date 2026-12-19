/**
 * THE QUIET COUNTER. What a watch remembers between checks so the next wake can say "checked 120 times, all quiet until
 * now" without any ferret re-reading anything. Stored by the daemon; these functions only compute the next value.
 */
import type { Instant } from '@ferretry/std';
import type { Observation } from './observation.ts';

/** What the filter chain needs from before this check. */
export interface Previous {
  /** The fingerprint of the last GOOD check; the `changed` rule compares against it. */
  readonly lastFingerprint?: string | undefined;
  /** Probe failures in a row, not counting the check being judged. */
  readonly failuresInARow: number;
}

export interface WatchStats extends Previous {
  /** Every check ever made. */
  readonly checks: number;
  /** Checks that woke the ferret. */
  readonly wakes: number;
  /** Quiet checks since the last wake (or since the start). */
  readonly quietRun: number;
  /** When that quiet run began: the first check after the last wake. */
  readonly quietSince?: Instant | undefined;
  /** When the last check FINISHED. */
  readonly lastRunAt?: Instant | undefined;
  /** The SCHEDULED start of the last tick that ran: the watch's place on its grid (see `Schedule`). */
  readonly lastTickAt?: Instant | undefined;
  /**
   * When the watch began: the first tick of its grid. REQUIRED, and the ONE home of this fact: the timer (`nextRunAt`,
   * `dueTick`) and the window's proof (`expectedChecks`) both read it from here, so they cannot count from different
   * starts. It is set once by {@link emptyStats} and never filled in from a check, because a first check that runs late
   * (a daemon that was down) would otherwise hide the missed ticks from the coverage proof.
   */
  readonly startedAt: Instant;
  /** Set when the lead or the owner stopped the watch. */
  readonly stoppedAt?: Instant | undefined;
}

export const emptyStats = (startedAt: Instant): WatchStats => ({
  checks: 0,
  wakes: 0,
  quietRun: 0,
  failuresInARow: 0,
  startedAt,
});

/** The outcome of a check as far as the counter cares. */
export type CheckOutcome = 'quiet' | 'wake';

/**
 * Folds one finished check into the counter. A wake restarts the quiet run; a probe failure never resets the fingerprint.
 * `tickAt` is the SCHEDULED start of the tick this check answers (what `dueTick` returned); without it the check's own
 * time stands in, which is only right for a caller that does not run on the grid.
 */
export const recordCheck = (
  stats: WatchStats,
  observation: Observation,
  outcome: CheckOutcome,
  tickAt: Instant = observation.at,
): WatchStats => {
  const good = observation.status === 'ok';
  const quiet = outcome === 'quiet';
  return {
    ...stats,
    checks: stats.checks + 1,
    wakes: stats.wakes + (quiet ? 0 : 1),
    quietRun: quiet ? stats.quietRun + 1 : 0,
    quietSince: quiet ? (stats.quietRun === 0 ? observation.at : stats.quietSince) : undefined,
    failuresInARow: good ? 0 : stats.failuresInARow + 1,
    lastFingerprint: good && observation.fingerprint !== undefined ? observation.fingerprint : stats.lastFingerprint,
    lastRunAt: observation.at,
    lastTickAt: tickAt,
  };
};

/** Marks the watch stopped. Stopping twice keeps the first time. */
export const stopWatch = (stats: WatchStats, at: Instant): WatchStats =>
  stats.stoppedAt === undefined ? { ...stats, stoppedAt: at } : stats;
