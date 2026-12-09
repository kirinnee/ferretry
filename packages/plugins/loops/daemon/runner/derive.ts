/**
 * WHAT A LOOP'S LAST DAY OF ENDINGS SAYS (pure, over rows the repo read): which trigger keys have a newest round that may
 * continue, which dead workers still wait for a decision, and how many dead workers ended the loop's latest runs in a row.
 * A run is in `mark` when the runner already decided about it (`retried`, or the `halted` it caused), so a loop the owner
 * resumes starts counting again from that run, and a decision is made once.
 */
import type { RunView } from './state.ts';

export interface Derived {
  readonly heads: readonly RunView[];
  readonly deadHeads: readonly RunView[];
  readonly deadStreak: number;
}

const newer = (a: RunView, b: RunView): boolean => a.round > b.round || (a.round === b.round && a.attempt > b.attempt);

/**
 * `ended` is every run of ONE loop that ended in the last day, any order. `open` is the loop's queued, starting and running
 * runs. `continuing` is false for a cron loop (a slot is never continued).
 */
export const derive = (ended: readonly RunView[], open: readonly RunView[], continuing: boolean): Derived => {
  const busyKeys = new Set(open.map(run => run.triggerKey));
  const busyRounds = new Set(open.map(run => `${run.triggerKey}\u0000${String(run.round)}`));
  const newestOfKey = new Map<string, RunView>();
  const newestOfRound = new Map<string, RunView>();
  for (const run of ended) {
    const key = newestOfKey.get(run.triggerKey);
    if (key === undefined || newer(run, key)) newestOfKey.set(run.triggerKey, run);
    const roundKey = `${run.triggerKey}\u0000${String(run.round)}`;
    const round = newestOfRound.get(roundKey);
    if (round === undefined || run.attempt > round.attempt) newestOfRound.set(roundKey, run);
  }
  const heads = continuing ? [...newestOfKey.values()].filter(run => !busyKeys.has(run.triggerKey)) : [];
  const deadHeads = [...newestOfRound.entries()]
    .filter(([roundKey, run]) => run.reasonClass === 'dead-worker' && run.mark === null && !busyRounds.has(roundKey))
    .map(([, run]) => run);
  // Newest first, ignoring what never ran (a skipped run is not a try).
  const tries = ended
    .filter(run => run.state !== 'skipped')
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || b.seq - a.seq);
  let deadStreak = 0;
  for (const run of tries) {
    if (run.reasonClass !== 'dead-worker' || run.mark === 'halted') break;
    deadStreak += 1;
  }
  return { heads, deadHeads, deadStreak };
};
