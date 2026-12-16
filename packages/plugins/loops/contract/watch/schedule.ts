/**
 * WHEN A WATCH RUNS, as ONE schedule the timer and the proof both read. Ticks sit on a fixed grid: the first at the
 * watch's start, then every `everySec` after it, MEASURED FROM THE SCHEDULED STARTS and never from when a probe happened
 * to finish, so a slow probe does not stretch the cadence. The window's end is EXCLUSIVE: a tick at the deadline is not
 * run. Jitter-free and clock-free: the same inputs always give the same answer, so a restarted daemon resumes exactly
 * where the old one was and a test needs no clock.
 *
 * The window report counts the same ticks (`tickCount`), so "80 percent of the checks the cadence expected" and "the
 * checks the timer ran" are one fact.
 */
import { epochMs, instantFromEpochMs, type Instant } from '@ferretry/std';
import type { WatchSpec } from './spec.ts';
import type { WatchStats } from './stats.ts';

/**
 * Where a watch is on its grid: when it began, and the scheduled start of the last tick it ran (not when its probe
 * finished; absent before the first). It is a slice of {@link WatchStats} ON PURPOSE, not a second record: the timer and
 * the window proof read the same `startedAt`, so a caller passes the stored stats and the two cannot disagree.
 */
export type Schedule = Pick<WatchStats, 'startedAt' | 'lastTickAt'>;

const stepMs = (watch: WatchSpec): number => watch.everySec * 1000;

const untilMs = (watch: WatchSpec): number | undefined =>
  watch.window === 'forever' ? undefined : epochMs(watch.window.until);

/** The tick at `index` on the grid: index 0 is the start. */
export const tickAt = (watch: WatchSpec, startedAt: Instant, index: number): Instant =>
  instantFromEpochMs(epochMs(startedAt) + index * stepMs(watch));

/**
 * How many ticks the window holds: the start counts, the end does not. `undefined` for a watch that runs for ever. A
 * window that ended before the watch began holds none.
 */
export const tickCount = (watch: WatchSpec, startedAt: Instant): number | undefined => {
  const until = untilMs(watch);
  if (until === undefined) return undefined;
  const span = until - epochMs(startedAt);
  return span <= 0 ? 0 : Math.ceil(span / stepMs(watch));
};

/**
 * The next tick not yet run, or `null` when the window has ended. A window that has ended by `now` is over even when a
 * tick is overdue (a daemon waking from a long pause must not probe a watch that is done), so the end is tested against
 * `now` as well as against the tick.
 */
export const nextRunAt = (watch: WatchSpec, schedule: Schedule, now: Instant): Instant | null => {
  const start = epochMs(schedule.startedAt);
  const index =
    schedule.lastTickAt === undefined
      ? 0
      : Math.max(0, Math.floor((epochMs(schedule.lastTickAt) - start) / stepMs(watch)) + 1);
  const next = start + index * stepMs(watch);
  const until = untilMs(watch);
  if (until !== undefined && (epochMs(now) >= until || next >= until)) return null;
  return instantFromEpochMs(next);
};

/**
 * The tick to run now, or `null`. After an outage several ticks are overdue; only the latest is returned, and the caller
 * records it as `lastTickAt`, so the missed ones are missed (and cost the proof their share) instead of fired in a burst.
 */
export const dueTick = (watch: WatchSpec, schedule: Schedule, now: Instant): Instant | null => {
  const next = nextRunAt(watch, schedule, now);
  if (next === null || epochMs(next) > epochMs(now)) return null;
  const start = epochMs(schedule.startedAt);
  const latest = Math.floor((epochMs(now) - start) / stepMs(watch));
  return instantFromEpochMs(start + latest * stepMs(watch));
};

/** True when a check should run now. Never true once the window has ended. */
export const due = (watch: WatchSpec, schedule: Schedule, now: Instant): boolean =>
  dueTick(watch, schedule, now) !== null;
