/** The planning job: how often the board looks at what could run, and the name `kick` wakes it by. */
export const WORK_PLAN_JOB = 'board-work-plan';
/** Every 30 seconds (and soon after any board write, ferret start or stop): a deadline is noticed within one beat. */
export const WORK_PLAN_INTERVAL_MS = 30_000;

import type { TaskId } from '../../../contract/index.ts';
import type { DeadlineSweep } from './deadline-sweep.ts';
import { type Effects, Recording } from './effects.ts';
import type { WorkPlanReport, WorkPlanner } from './planner.ts';
import type { ReconcileReport, Reconciler } from './reconciler.ts';

type JobReport = WorkPlanReport & { readonly failed: readonly TaskId[] };

/** What a tick returns: the last pass's report, and what the reconciler did across the tick's passes. */
export type TickReport = JobReport & { readonly dispatch?: ReconcileReport };

/** A tick plans, acts and plans again at most this often: an emergency does not wait a beat behind a failed task, and a bug cannot loop. */
const MAX_PASSES = 2;

/**
 * One pipeline: the independent deadline sweep runs to completion, then the planner plans the board as the sweep left it. The planner
 * COMMITS what it decides (a stall, a resume and the dispatcher's intents) in one revision-guarded chain; the sweep commits the stop a
 * failed task is owed in the write that fails it. `tick` runs it with the ports' own effects and then lets the RECONCILER execute the
 * open intents. `preview` runs the SAME pipeline with ONE {@link Recording} for both steps: the sweep's fails and the planner's stalls,
 * resumes and intents are decided and kept, never written, and the planner reads them back, as it does after a real sweep. A preview is
 * therefore the report a tick on this clock and roster would return, and it starts and stops nothing.
 */
export class WorkPlanJob {
  constructor(
    private readonly deadlines: DeadlineSweep,
    private readonly planner: WorkPlanner,
    private readonly reconciler?: Reconciler,
    /** Told which starts wait because something cannot be read, after each tick: a day of it is the owner's to know. */
    private readonly unread?: (waits: WorkPlanReport['waits']) => Promise<void>,
  ) {}

  preview(): Promise<JobReport> {
    const recording = new Recording();
    return this.run(recording, recording);
  }

  /**
   * Plans, then reconciles. When the reconciler freed a place (it stopped a ferret, or closed an intent as refused or given up) the plan is made
   * again IN THE SAME TICK and reconciled once more; the second pass reads the roster, the open intents and the refusals afresh.
   */
  async tick(): Promise<TickReport> {
    let report = await this.run(this.deadlines.live, this.planner.live);
    if (this.reconciler === undefined) return report;
    let dispatch = await this.reconciler.run();
    for (let pass = 1; dispatch.freed && pass < MAX_PASSES; pass += 1) {
      const again = await this.run(this.deadlines.live, this.planner.live);
      dispatch = merged(dispatch, await this.reconciler.run());
      report = followed(report, again);
    }
    await this.unread?.(report.waits);
    return { ...report, dispatch };
  }

  private async run(sweeping: Effects, planning: Effects): Promise<JobReport> {
    const sweep = await this.deadlines.run(sweeping);
    const plan = await this.planner.run(planning);
    const problems = [sweep.problem, plan.problem].filter(problem => problem !== undefined);
    return {
      ...plan,
      ...(problems.length === 0 ? {} : { problem: problems.join('; ') }),
      failed: sweep.failed,
      refused: [...sweep.refused, ...plan.refused],
    };
  }
}

/** The report of a tick that planned twice: the second pass's plan and reading, with everything either pass failed, stalled or resumed. */
const followed = (first: JobReport, second: JobReport): JobReport => ({
  ...second,
  failed: [...new Set([...first.failed, ...second.failed])],
  stalled: [...new Set([...first.stalled, ...second.stalled])],
  resumed: [...new Set([...first.resumed, ...second.resumed])],
  intents: [...first.intents, ...second.intents],
  refused: [...first.refused, ...second.refused],
});

/** The two passes of one tick as one report: what the first did and what the second did. */
const merged = (first: ReconcileReport, second: ReconcileReport): ReconcileReport => ({
  ...(second.held === undefined ? (first.held === undefined ? {} : { held: first.held }) : { held: second.held }),
  started: [...first.started, ...second.started],
  continued: [...first.continued, ...second.continued],
  resumed: [...first.resumed, ...second.resumed],
  ordered: [...first.ordered, ...second.ordered],
  stopped: [...first.stopped, ...second.stopped],
  closed: [...first.closed, ...second.closed],
  freed: second.freed,
});
