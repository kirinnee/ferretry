/**
 * The orders the board's scheduler gives for work no single ferret holds (hook `board.work-dispatch`, declared by Board). Loops
 * runs a make task's rounds, so it takes the orders for them.
 *
 * - `pause` asks the rounds to stop AT THE END OF THE ROUND in progress: the round's builder or fixer and its reviewers finish (none
 *   is stopped), no next round opens, and the run is then held, not ended; the answer says whether the round still runs. A task
 *   with no active rounds has nothing to pause: not taken, and the board then stops a helper that holds it.
 * - `start` is taken only to RESUME a run that was paused: its pause clears and the next round opens. Starting rounds from nothing
 *   needs the lead's round plan (its reviewers and its performance spec), which the scheduler does not hold; until that is wired
 *   (E11) the board is told so in words and the task stays where it is.
 * - `stop` (a task that failed) ends the run at once, every role stopped, as the lead's own stop does.
 *
 * A watch task is no rounds: not taken.
 */
import type { WorkDispatchTaker, WorkOrder, WorkOrderAnswer } from '@ferretry/plugin-board/contract';
import type { RoundRunRow } from '../../../contract/index.ts';

export interface RoundStopper {
  get(task: string): Promise<RoundRunRow | undefined>;
  stopRun(run: RoundRunRow, reason: string): Promise<void>;
  pauseAfterRound(run: RoundRunRow): Promise<{ readonly running: boolean }>;
  resumeRun(run: RoundRunRow): Promise<void>;
}

const NO_PLAN = 'starting rounds needs the lead’s round plan, which the scheduler does not hold yet';

export const workDispatchTaker = (rounds: RoundStopper): WorkDispatchTaker => ({
  async dispatch(order: WorkOrder): Promise<WorkOrderAnswer> {
    if (order.kind !== 'make') return { taken: false, why: `loops runs rounds, not ${order.kind} work` };
    const run = await rounds.get(order.task);
    if (order.action === 'start') {
      if (run?.state !== 'active' || run.pause === 'none') return { taken: false, why: NO_PLAN };
      await rounds.resumeRun(run);
      return { taken: true };
    }
    if (run === undefined || run.state !== 'active') return { taken: false, why: `${order.task} has no active rounds` };
    if (order.action === 'stop') {
      await rounds.stopRun(run, order.why);
      return { taken: true };
    }
    if (run.pause === 'held') return { taken: true };
    const paused = await rounds.pauseAfterRound(run);
    return { taken: true, ...(paused.running ? { running: true } : {}) };
  },
});
