/**
 * The orders the board's scheduler gives for work no single ferret holds (hook `board.work-dispatch`, declared by Board). Loops
 * runs a make task's rounds, so it takes the orders for them.
 *
 * - `stop` and `pause` stop the task's active rounds (a pause makes room for an emergency; the rounds are started again by a
 *   start). A task with no active rounds has nothing to stop: not taken, and the board says nothing of it.
 * - `start` is NOT taken here: starting rounds needs the lead's round plan (its reviewers and its performance spec), which the
 *   scheduler does not hold. Until that is wired (E11) the board is told so in words and the task stays where it is.
 *
 * A watch task is no rounds: not taken.
 */
import type { WorkDispatchTaker, WorkOrder, WorkOrderAnswer } from '@ferretry/plugin-board/contract';
import type { RoundRunRow } from '../../../contract/index.ts';

export interface RoundStopper {
  get(task: string): Promise<RoundRunRow | undefined>;
  stopRun(run: RoundRunRow, reason: string): Promise<void>;
}

export const workDispatchTaker = (rounds: RoundStopper): WorkDispatchTaker => ({
  async dispatch(order: WorkOrder): Promise<WorkOrderAnswer> {
    if (order.kind !== 'make') return { taken: false, why: `loops runs rounds, not ${order.kind} work` };
    if (order.action === 'start')
      return {
        taken: false,
        why: 'starting rounds needs the lead’s round plan, which the scheduler does not hold yet',
      };
    const run = await rounds.get(order.task);
    if (run === undefined || run.state !== 'active') return { taken: false, why: `${order.task} has no active rounds` };
    await rounds.stopRun(run, order.why);
    return { taken: true };
  },
});
