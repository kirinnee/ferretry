/**
 * The orders the board's scheduler gives for work no single ferret holds (hook `board.work-dispatch`, declared by Board). Loops
 * runs a make task's rounds, so it takes the orders for them.
 *
 * The board NEVER keeps a run held across a holder change, so a run is either going, ending after its round, or ended:
 *
 * - `pause` asks the rounds to stop AT THE END OF THE ROUND in progress: the round's builder or fixer and its reviewers finish (none
 *   is stopped), no next round opens, and the run then ENDS on the runner's next tick (never kept); the answer says whether the round
 *   still runs. A task with no active rounds has nothing to pause: not taken.
 * - `stop` ends the run at once, every role stopped. With an emergency named (`for`) it is the SCHEDULER'S end: the run's end row
 *   carries {@link PAUSED_END}, the one cause the scheduler gives, so the run can be started again. Without one (a task that failed) it
 *   carries the board's own words and is never started again by the scheduler.
 * - `start` is an ordinary start, and the scheduler only sends it when the PLAN gave the task a slot (a paused task resumes only
 *   through `plan.assign`). It is taken only to START AGAIN a run the SCHEDULER ended: a fresh run on the same task under the same lead,
 *   folder and runtimes, which reads the rounds ledger the old run kept. The proof is the run's OWN end row (its reason is
 *   {@link PAUSED_END}), so a run anyone else ended (`fy round stop` by the lead or the owner, the Warden, a refusal, a crash end) is
 *   NEVER started, whatever pause request was recorded before it: the answer says `explicit` and the board parks the task. The answers:
 *   no run, a run going and a run that passed are `idle` (nothing for the scheduler to start); a run still ending after its pause is
 *   refused for now (the board asks again next tick); a restart the run's own checks refuse (the spend gate, a changed config) says why.
 *
 * A watch task is no rounds: nothing to do (`idle`).
 */
import type { WorkDispatchTaker, WorkOrder, WorkOrderAnswer } from '@ferretry/plugin-board/contract';
import type { RoundRunRow } from '../../../contract/index.ts';
import { PAUSED_END } from './paused-end.ts';

export interface RoundStopper {
  get(task: string): Promise<RoundRunRow | undefined>;
  stopRun(run: RoundRunRow, reason: string): Promise<void>;
  pauseAfterRound(run: RoundRunRow): Promise<{ readonly running: boolean }>;
  /** A fresh run for a run the scheduler's pause ended: `why` says what refused it. */
  restartRun(run: RoundRunRow): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: string }>;
}

const NO_PLAN = 'starting rounds needs the lead’s round plan, which the scheduler does not hold yet';

/** Why a start is not a restart: nothing the scheduler ended, so there is nothing for the scheduler to start. */
const idle = (why: string): WorkOrderAnswer => ({ taken: false, why, idle: true });

/**
 * How many ferrets starting a task's rounds again will run: its helper, the builder or fixer and the reviewers of the run it kept.
 * `undefined` when no run is kept (the lead's own round plan decides, so the plan counts the helper alone).
 */
export const startFerrets = (run: RoundRunRow | undefined): number | undefined =>
  run === undefined ? undefined : 2 + run.config.runtimes.reviewers.length;

export const workDispatchTaker = (rounds: RoundStopper): WorkDispatchTaker => ({
  async dispatch(order: WorkOrder): Promise<WorkOrderAnswer> {
    if (order.kind !== 'make') return idle(`loops runs rounds, not ${order.kind} work`);
    const run = await rounds.get(order.task);
    if (order.action === 'start') return await start(rounds, order, run);
    if (run === undefined || run.state !== 'active') return { taken: false, why: `${order.task} has no active rounds` };
    if (order.action === 'stop') {
      // The scheduler's own end (an emergency is named) carries the one cause the board may start again.
      await rounds.stopRun(run, order.for === undefined ? order.why : PAUSED_END);
      return { taken: true };
    }
    if (run.pause === 'held') return { taken: true };
    const paused = await rounds.pauseAfterRound(run);
    return { taken: true, ...(paused.running ? { running: true } : {}) };
  },
  async startFerrets(task: string): Promise<number | undefined> {
    return startFerrets(await rounds.get(task));
  },
});

const start = async (
  rounds: RoundStopper,
  order: WorkOrder,
  run: RoundRunRow | undefined,
): Promise<WorkOrderAnswer> => {
  if (run === undefined) return idle(NO_PLAN);
  if (run.state === 'active')
    return run.pause === 'none'
      ? idle(`${order.task} has rounds going`)
      : {
          taken: false,
          why: `the rounds of ${order.task} are still ending after their pause: they start again once they ended`,
        };
  if (run.state === 'passed') return idle(`the rounds of ${order.task} passed`);
  if (run.reason !== PAUSED_END)
    return {
      taken: false,
      explicit: true,
      why: `the rounds of ${order.task} were ended by their own stop, not the scheduler's (${run.reason ?? run.state}): the lead starts them again`,
    };
  const restarted = await rounds.restartRun(run);
  return restarted.ok
    ? { taken: true }
    : {
        taken: false,
        why: `rounds ${String(run.generation)} of ${order.task} stopped for an emergency and could not start again: ${restarted.why}`,
      };
};
