/**
 * WHERE A WATCH STANDS IN ITS WINDOW. A watch with a window is done when the window passes; a quiet window can show a
 * fix held (the parent `make` card's `proven` milestone). This returns the FACT and a flag. It never acts: marking a
 * card proven, or anything else on a card, is the board's decision, not the watch's.
 */
import { epochMs, type Instant } from '@ferretry/std';
import type { WatchSpec } from './spec.ts';
import type { WatchStats } from './stats.ts';

export type WindowState = 'running' | 'passed-quiet' | 'passed-with-wakes' | 'stopped';

export interface WindowReport {
  readonly state: WindowState;
  /**
   * True only for a window that passed with not one wake AND checks that cover it: at least
   * {@link MIN_COVERAGE_PERCENT} percent of the checks the cadence expected. A window the daemon slept through proves
   * nothing, so a few checks in a long window never set it.
   */
  readonly canProve: boolean;
}

/** Share of the expected checks a quiet window needs before it can show a fix held. */
export const MIN_COVERAGE_PERCENT = 80;

/** Checks the cadence expected from the start of the watch to the end of its window (at least one). */
export const expectedChecks = (watch: WatchSpec, stats: WatchStats): number => {
  if (watch.window === 'forever' || stats.startedAt === undefined) return 1;
  const span = epochMs(watch.window.until) - epochMs(stats.startedAt);
  return Math.max(1, Math.floor(span / (watch.everySec * 1000)));
};

export const windowState = (watch: WatchSpec, now: Instant, stats: WatchStats): WindowReport => {
  const until = watch.window === 'forever' ? undefined : epochMs(watch.window.until);
  // A stop before the window ended ends the watch early; a stop after it is only tidying up.
  if (stats.stoppedAt !== undefined && (until === undefined || epochMs(stats.stoppedAt) < until)) {
    return { state: 'stopped', canProve: false };
  }
  if (until === undefined || epochMs(now) < until) return { state: 'running', canProve: false };
  if (stats.wakes > 0) return { state: 'passed-with-wakes', canProve: false };
  return { state: 'passed-quiet', canProve: stats.checks * 100 >= expectedChecks(watch, stats) * MIN_COVERAGE_PERCENT };
};
