/**
 * WHEN A WATCH RUNS. Fixed cadence, no jitter: the same inputs always give the same answer, so a restarted daemon
 * resumes exactly where the old one was and a test needs no clock.
 */
import { epochMs, instantFromEpochMs, type Instant } from '@ferretry/std';
import type { WatchSpec } from './spec.ts';

/**
 * The next time the probe should run, or `null` when the window has ended by then. A watch that never ran is due now:
 * waiting a whole period for a first look would hide a problem that is already there.
 */
export const nextRunAt = (watch: WatchSpec, lastRunAt: Instant | undefined, now: Instant): Instant | null => {
  const next = lastRunAt === undefined ? epochMs(now) : epochMs(lastRunAt) + watch.everySec * 1000;
  if (watch.window !== 'forever' && next >= epochMs(watch.window.until)) return null;
  return instantFromEpochMs(next);
};

/** True when a check should run now. Never true once the window has ended. */
export const due = (watch: WatchSpec, lastRunAt: Instant | undefined, now: Instant): boolean => {
  const next = nextRunAt(watch, lastRunAt, now);
  return next !== null && epochMs(next) <= epochMs(now);
};
