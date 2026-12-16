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
  readonly lastRunAt?: Instant | undefined;
  /**
   * When the watch began. The daemon should pass it to {@link emptyStats} so a long outage at the start is visible to
   * the window's coverage check; otherwise it is the first check's time.
   */
  readonly startedAt?: Instant | undefined;
  /** Set when the lead or the owner stopped the watch. */
  readonly stoppedAt?: Instant | undefined;
}

export const emptyStats = (startedAt?: Instant): WatchStats => ({
  checks: 0,
  wakes: 0,
  quietRun: 0,
  failuresInARow: 0,
  startedAt,
});

/** The outcome of a check as far as the counter cares. */
export type CheckOutcome = 'quiet' | 'wake';

/** Folds one finished check into the counter. A wake restarts the quiet run; a probe failure never resets the fingerprint. */
export const recordCheck = (stats: WatchStats, observation: Observation, outcome: CheckOutcome): WatchStats => {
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
    startedAt: stats.startedAt ?? observation.at,
  };
};

/** Marks the watch stopped. Stopping twice keeps the first time. */
export const stopWatch = (stats: WatchStats, at: Instant): WatchStats =>
  stats.stoppedAt === undefined ? { ...stats, stoppedAt: at } : stats;
