/** The planning job: how often the board looks at what could run, and the name `kick` wakes it by. */
export const WORK_PLAN_JOB = 'board-work-plan';
/** Every 30 seconds (and at once on any board write, ferret start or stop): a deadline is noticed within one beat. */
export const WORK_PLAN_INTERVAL_MS = 30_000;

import type { TaskId } from '../../../contract/index.ts';
import type { DeadlineSweep } from './deadline-sweep.ts';
import type { WorkPlanReport, WorkPlanner } from './planner.ts';

type JobReport = WorkPlanReport & { readonly failed: readonly TaskId[] };

/** The same job runs the independent sweep to completion before starting the planner. Preview stays read-only. */
export class WorkPlanJob {
  constructor(
    private readonly deadlines: DeadlineSweep,
    private readonly planner: WorkPlanner,
  ) {}

  async preview(): Promise<JobReport> {
    return { ...(await this.planner.preview()), failed: [] };
  }

  async tick(): Promise<JobReport> {
    const sweep = await this.deadlines.tick();
    const plan = await this.planner.tick();
    const problems = [sweep.problem, plan.problem].filter(problem => problem !== undefined);
    return {
      ...plan,
      ...(problems.length === 0 ? {} : { problem: problems.join('; ') }),
      failed: sweep.failed,
      refused: [...sweep.refused, ...plan.refused],
    };
  }
}
