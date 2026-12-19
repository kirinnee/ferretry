/**
 * The orders the board's scheduler gives for work no single ferret holds (hook `board.work-dispatch`, declared by Board). Loops
 * runs a make task's rounds, so it takes the orders for them.
 *
 * The board NEVER keeps a run held across a holder change, so a run is either going, ending after its round, or ended:
 *
 * - `pause` asks the rounds to stop AT THE END OF THE ROUND in progress: the round's builder or fixer and its reviewers finish (none
 *   is stopped), no next round opens, and the run then ENDS on the runner's next tick (never kept); the answer says whether the round
 *   still runs. A task with no active rounds has nothing to pause: not taken, and the board then stops a helper that holds it.
 * - `stop` ends the run at once, every role stopped, as the lead's own stop does: a task that failed, or a task whose round ended
 *   for an emergency (the rounds ledger is kept either way).
 * - `start` is an ordinary start, taken only to RESTART a run the scheduler's pause ended (the same holder resumed): a fresh run on
 *   the same task under the same lead, folder and runtimes, which reads the rounds ledger the old run kept and opens the next
 *   round. Starting rounds from nothing needs the lead's round plan (its reviewers and its performance spec), which the scheduler
 *   does not hold; until that is wired (E11) the board is told so in words and the task stays where it is. A REPLACED holder starts
 *   its own rounds, and so does a lead a task was handed to: there is no run held for them to find.
 *
 * A watch task is no rounds: not taken.
 */
import type { WorkDispatchTaker, WorkOrder, WorkOrderAnswer } from '@ferretry/plugin-board/contract';
import type { RoundRunRow } from '../../../contract/index.ts';

export interface RoundStopper {
  get(task: string): Promise<RoundRunRow | undefined>;
  stopRun(run: RoundRunRow, reason: string): Promise<void>;
  pauseAfterRound(run: RoundRunRow): Promise<{ readonly running: boolean }>;
  /** A fresh run for a run the scheduler's pause ended: `why` says what refused it. */
  restartRun(run: RoundRunRow): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: string }>;
}

const NO_PLAN = 'starting rounds needs the lead’s round plan, which the scheduler does not hold yet';

export const workDispatchTaker = (rounds: RoundStopper): WorkDispatchTaker => ({
  async dispatch(order: WorkOrder): Promise<WorkOrderAnswer> {
    if (order.kind !== 'make') return { taken: false, why: `loops runs rounds, not ${order.kind} work` };
    const run = await rounds.get(order.task);
    if (order.action === 'start') {
      // Only a run the scheduler's pause ended is started again; a run that went on, or ended any other way, is not the board's to start.
      if (run?.state !== 'stopped' || run.pause !== 'held') return { taken: false, why: NO_PLAN };
      const restarted = await rounds.restartRun(run);
      return restarted.ok ? { taken: true } : { taken: false, why: restarted.why };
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
