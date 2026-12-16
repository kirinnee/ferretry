/**
 * WHERE A WATCH STANDS IN ITS WINDOW. A watch with a window is done when the window passes; a quiet window can show a
 * fix held (the parent `make` card's `proven` milestone). This returns the FACT and a flag. It never acts: marking a
 * card proven, or anything else on a card, is the board's decision, not the watch's.
 */
import { epochMs, type Instant } from '@ferretry/std';
import { tickCount } from './schedule.ts';
import type { WatchSpec } from './spec.ts';
import type { WatchStats } from './stats.ts';

export type WindowState = 'running' | 'passed-quiet' | 'passed-with-wakes' | 'stopped';

export interface WindowReport {
  readonly state: WindowState;
  /**
   * True only for a window that passed with not one wake AND checks that cover it: at least
   * {@link MIN_COVERAGE_PERCENT} percent of the ticks the schedule holds for the window. A window the daemon slept through proves
   * nothing, so a few checks in a long window never set it.
   */
  readonly canProve: boolean;
}

/** Share of the expected checks a quiet window needs before it can show a fix held. */
export const MIN_COVERAGE_PERCENT = 80;

/**
 * The ticks the schedule holds for this window (see `tickCount`: the start counts, the end does not), which the timer
 * and this proof share. A window with no start to count from, or one that holds no tick, expects none to be covered.
 */
export const expectedChecks = (watch: WatchSpec, stats: WatchStats): number =>
  stats.startedAt === undefined ? 0 : (tickCount(watch, stats.startedAt) ?? 0);

export const windowState = (watch: WatchSpec, now: Instant, stats: WatchStats): WindowReport => {
  const until = watch.window === 'forever' ? undefined : epochMs(watch.window.until);
  // A stop before the window ended ends the watch early; a stop after it is only tidying up.
  if (stats.stoppedAt !== undefined && (until === undefined || epochMs(stats.stoppedAt) < until)) {
    return { state: 'stopped', canProve: false };
  }
  if (until === undefined || epochMs(now) < until) return { state: 'running', canProve: false };
  if (stats.wakes > 0) return { state: 'passed-with-wakes', canProve: false };
  const expected = expectedChecks(watch, stats);
  return { state: 'passed-quiet', canProve: expected > 0 && stats.checks * 100 >= expected * MIN_COVERAGE_PERCENT };
};
