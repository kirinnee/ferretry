/**
 * The orders the board's scheduler gives for work no single ferret holds (hook `board.work-dispatch`, declared by Board). Loops
 * runs a make task's rounds, so it takes the orders for them.
 *
 * The scheduler's ONE order here is `stop`: a task that FAILED (its deadline passed) has its rounds ended at once, every role stopped,
 * with the board's own words as the reason. Nothing the scheduler asks ever starts rounds: a make task's rounds are the lead's own to
 * start (`fy round start`), and the scheduler's plan only counts them.
 *
 * `startFerrets` is what the plan reads about a make task's rounds: how many ferrets they run in all (see {@link startFerrets}).
 *
 * A watch task is no rounds: Loops does not run it. Emergency preemption (pausing and resuming rounds) is NOT here: it is the follow-up
 * E6p, which keeps a durable pause record per task.
 */
import type { WorkDispatchTaker, WorkOrder, WorkOrderAnswer } from '@ferretry/plugin-board/contract';
import type { RoundRunRow } from '../../../contract/index.ts';

export interface RoundStopper {
  get(task: string): Promise<RoundRunRow | undefined>;
  stopRun(run: RoundRunRow, reason: string): Promise<void>;
}

/**
 * How many ferrets a make task's ACTIVE run holds or will launch in all: its helper, the builder or fixer and the reviewers of the run.
 * `undefined` when the run is not active (nothing is launched any more: it passed, tripped or stopped) or there is none (the lead's own
 * round plan decides, so the plan counts the helper alone).
 *
 * The board reserves this many ferrets for the task from the moment its helper holds it until the run ends, so the roles Loops has not
 * launched yet (between two Board ticks, or between two rounds) are never handed to another task.
 */
export const startFerrets = (run: RoundRunRow | undefined): number | undefined =>
  run === undefined || run.state !== 'active' ? undefined : 2 + run.config.runtimes.reviewers.length;

export const workDispatchTaker = (rounds: RoundStopper): WorkDispatchTaker => ({
  async dispatch(order: WorkOrder): Promise<WorkOrderAnswer> {
    if (order.kind !== 'make') return { taken: false, why: `loops runs rounds, not ${order.kind} work` };
    const run = await rounds.get(order.task);
    if (run === undefined || run.state !== 'active') return { taken: false, why: `${order.task} has no active rounds` };
    await rounds.stopRun(run, order.why);
    return { taken: true };
  },
  async startFerrets(task: string): Promise<number | undefined> {
    return startFerrets(await rounds.get(task));
  },
});
