/** The planning job: how often the board looks at what could run, and the name `kick` wakes it by. */
export const WORK_PLAN_JOB = 'board-work-plan';
/** Every 30 seconds (and at once on any board write, ferret start or stop): a deadline is noticed within one beat. */
export const WORK_PLAN_INTERVAL_MS = 30_000;

import type { TaskId } from '../../../contract/index.ts';
import type { DeadlineSweep } from './deadline-sweep.ts';
import { type Effects, Recording } from './effects.ts';
import type { WorkPlanReport, WorkPlanner } from './planner.ts';

type JobReport = WorkPlanReport & { readonly failed: readonly TaskId[] };

/**
 * One pipeline: the independent deadline sweep runs to completion, then the planner plans the board as the sweep left it.
 * `tick` runs it with the ports' own effects. `preview` runs the SAME pipeline with ONE {@link Recording} for both steps: the sweep's
 * fails and the planner's stalls and resumes are decided and kept, never written, and the planner reads the sweep's fails back, as it
 * does after a real sweep. A preview is therefore the report a tick on this clock and roster would return.
 */
export class WorkPlanJob {
  constructor(
    private readonly deadlines: DeadlineSweep,
    private readonly planner: WorkPlanner,
  ) {}

  preview(): Promise<JobReport> {
    const recording = new Recording();
    return this.run(recording, recording);
  }

  tick(): Promise<JobReport> {
    return this.run(this.deadlines.live, this.planner.live);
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
