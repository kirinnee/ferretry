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
   * True only for a window that passed with at least one check and not one wake. A window nobody looked through proves
   * nothing, so zero checks never sets it.
   */
  readonly canProve: boolean;
}

export const windowState = (watch: WatchSpec, now: Instant, stats: WatchStats): WindowReport => {
  const until = watch.window === 'forever' ? undefined : epochMs(watch.window.until);
  // A stop before the window ended ends the watch early; a stop after it is only tidying up.
  if (stats.stoppedAt !== undefined && (until === undefined || epochMs(stats.stoppedAt) < until)) {
    return { state: 'stopped', canProve: false };
  }
  if (until === undefined || epochMs(now) < until) return { state: 'running', canProve: false };
  if (stats.wakes > 0) return { state: 'passed-with-wakes', canProve: false };
  return { state: 'passed-quiet', canProve: stats.checks > 0 };
};
