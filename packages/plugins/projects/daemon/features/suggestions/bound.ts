import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

/**
 * How long after the time is up one disk call already begun is still waited for. Past it the call is given up on (it may
 * finish later, on its own), so a call that never returns cannot hold the job's lane.
 */
const GIVE_UP_AFTER_MS = 1_000;

/** One piece of background work's clock: whether its time (or its job) is over, and a way to stop waiting for a stuck call. */
export interface SuggestBound {
  /** The time allowed is spent, or the job was told to stop. Asked before each step, never after the fact. */
  expired(): boolean;
  /**
   * Waits for `work`, but not past the deadline plus {@link GIVE_UP_AFTER_MS} (or the job being told to stop): then it answers
   * `undefined` and the call is left to finish by itself. A call that answers `undefined` itself is the same to the caller:
   * nothing was learned.
   */
  within<T>(work: Promise<T>): Promise<T | undefined>;
}

/**
 * A bound of `ms` from now on `clock`, also over when `signal` aborts. A call already begun is waited for `graceMs` past
 * the deadline (a reply to a person keeps it short).
 */
export function suggestBound(
  clock: Pick<Clock, 'nowMs' | 'sleep'>,
  signal: AbortSignal,
  ms: number,
  graceMs: number = GIVE_UP_AFTER_MS,
): SuggestBound {
  const deadline = clock.nowMs() + ms;
  return {
    expired: () => signal.aborted || clock.nowMs() >= deadline,
    within: async work => {
      const finished = new AbortController();
      const stop = AbortSignal.any([signal, finished.signal]);
      const giveUp = clock
        .sleep(milliseconds(Math.max(deadline - clock.nowMs(), 0) + graceMs), stop)
        .then(() => undefined);
      // A stopped job or the end of this wait rejects the sleep: that is the wait being over, not a failure.
      const gave = giveUp.catch(() => undefined);
      try {
        return await Promise.race([work, gave]);
      } finally {
        finished.abort();
      }
    },
  };
}

/** A bound with no clock: never expired, never gives up. For a caller that has no deadline (and for tests). */
export const UNBOUNDED: SuggestBound = { expired: () => false, within: work => work };
