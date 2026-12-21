/** The planning job: how often the board looks at what could run, and the name `kick` wakes it by. */
export const WORK_PLAN_JOB = 'board-work-plan';
/** Every 30 seconds (and soon after any board write, ferret start or stop): a deadline is noticed within one beat. */
export const WORK_PLAN_INTERVAL_MS = 30_000;

import { ACT_REVISION } from './act-gate.ts';
import type { TaskId } from '../../../contract/index.ts';
import type { DeadlineSweep } from './deadline-sweep.ts';
import type { DispatchReport, WorkDispatcher } from './dispatch.ts';
import { type Effects, Recording } from './effects.ts';
import type { WorkPlanReport, WorkPlanner } from './planner.ts';

type JobReport = WorkPlanReport & { readonly failed: readonly TaskId[] };

/** What a tick returns: the last pass's report, and what dispatch did across the tick's passes. */
export type TickReport = JobReport & { readonly dispatch?: DispatchReport };

/** The tasks whose work is stopped this pass: the ones the sweep failed now and the ones failed earlier whose work a live ferret still holds. */
const stoppable = (report: JobReport): readonly TaskId[] => [...new Set([...report.failed, ...report.stopping])];

/** A tick plans, acts and plans again at most this often: an emergency does not wait a beat behind a failed task, and a bug cannot loop. */
const MAX_PASSES = 2;

/**
 * One pipeline: the independent deadline sweep runs to completion, then the planner plans the board as the sweep left it.
 * `tick` runs it with the ports' own effects and then ACTS on the plan (the dispatcher: starts and stops). `preview` runs the
 * SAME pipeline with ONE {@link Recording} for both steps: the sweep's fails and the planner's stalls and resumes are decided and
 * kept, never written, and the planner reads the sweep's fails back, as it does after a real sweep. A preview is therefore the
 * report a tick on this clock and roster would return, and it starts and stops nothing.
 */
export class WorkPlanJob {
  constructor(
    private readonly deadlines: DeadlineSweep,
    private readonly planner: WorkPlanner,
    private readonly dispatcher?: WorkDispatcher,
  ) {}

  preview(): Promise<JobReport> {
    const recording = new Recording();
    return this.run(recording, recording);
  }

  /**
   * Plans, then dispatches. When dispatch stopped a ferret (a failed task's) the slot it held is
   * free, so the plan is made again IN THE SAME TICK and dispatched once more; the second pass reads the roster afresh.
   */
  async tick(): Promise<TickReport> {
    let report = await this.run(this.deadlines.live, this.planner.live);
    if (this.dispatcher === undefined) return report;
    let dispatch = await this.dispatcher.run(report, stoppable(report));
    // Every task a sweep fails is stopped by the pass that sees it: the bound below is on REPLANNING, never on stopping a failure.
    const stopped = new Set(stoppable(report));
    for (let pass = 1; dispatch.freed && pass < MAX_PASSES; pass += 1) {
      // The tasks the dispatcher was refused a start for are read as unstartable by the second plan: the next startable task is considered.
      const again = await this.run(
        this.deadlines.live,
        this.planner.live,
        new Map(dispatch.refused.map(each => [each.task, each.why])),
      );
      const fresh = stoppable(again).filter(id => !stopped.has(id));
      for (const id of fresh) stopped.add(id);
      dispatch = merged(dispatch, await this.dispatcher.run(again, fresh));
      report = followed(report, again);
    }
    return { ...report, dispatch };
  }

  private async run(sweeping: Effects, planning: Effects, refused?: ReadonlyMap<TaskId, string>): Promise<JobReport> {
    const sweep = await this.deadlines.run(sweeping);
    const plan = await this.planner.run(planning, refused);
    const problems = [sweep.problem, plan.problem].filter(problem => problem !== undefined);
    return Object.defineProperty(
      {
        ...plan,
        ...(problems.length === 0 ? {} : { problem: problems.join('; ') }),
        failed: sweep.failed,
        refused: [...sweep.refused, ...plan.refused],
      },
      ACT_REVISION,
      { value: plan[ACT_REVISION] },
    );
  }
}

/** The report of a tick that planned twice: the second pass's plan and reading, with everything either pass failed, stalled or resumed. */
const followed = (first: JobReport, second: JobReport): JobReport => ({
  ...second,
  failed: [...new Set([...first.failed, ...second.failed])],
  stalled: [...new Set([...first.stalled, ...second.stalled])],
  resumed: [...new Set([...first.resumed, ...second.resumed])],
  refused: [...first.refused, ...second.refused],
});

/** The two passes of one tick as one report: what the first did and what the second did. */
const merged = (first: DispatchReport, second: DispatchReport): DispatchReport => ({
  ...(second.held === undefined ? (first.held === undefined ? {} : { held: first.held }) : { held: second.held }),
  started: [...first.started, ...second.started],
  continued: [...first.continued, ...second.continued],
  resumed: [...first.resumed, ...second.resumed],
  ordered: [...first.ordered, ...second.ordered],
  stopped: [...first.stopped, ...second.stopped],
  handedBack: [...first.handedBack, ...second.handedBack],
  refused: [...first.refused, ...second.refused],
  freed: second.freed,
});
