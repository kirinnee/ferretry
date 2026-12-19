import { WATCH_CADENCE_MS, type WatchedPull } from '../../../contract/index.ts';

/**
 * How long to wait before looking at ONE repository again, from what its last look held:
 * 20 s while a PR is open there or CI is queued or running (the level check), else 60 s while a screen is open, else 5 min.
 * A repository nobody has looked at yet has no PRs to go by, so it reads as quiet until its first look.
 */
export function intervalFor(pulls: readonly WatchedPull[], viewed: boolean, activeRuns = 0): number {
  const hot =
    activeRuns > 0 || pulls.some(pull => pull.state === 'open' || pull.ci === 'running' || pull.ci === 'queued');
  if (hot) return WATCH_CADENCE_MS.hot;
  return viewed ? WATCH_CADENCE_MS.viewed : WATCH_CADENCE_MS.idle;
}

/** Whether some device read the status recently enough to count as having the PRs screen open. */
export const isViewed = (lastReadMs: number | undefined, nowMs: number): boolean =>
  lastReadMs !== undefined && nowMs - lastReadMs <= WATCH_CADENCE_MS.viewedWithinMs;
