/** The planning job: how often the board looks at what could run, and the name `kick` wakes it by. */
export const WORK_PLAN_JOB = 'board-work-plan';
/** Every 30 seconds (and at once on any board write, ferret start or stop): a deadline is noticed within one beat. */
export const WORK_PLAN_INTERVAL_MS = 30_000;

import type { TaskId } from '../../../contract/index.ts';
import type { DeadlineSweep } from './deadline-sweep.ts';
import type { WorkPlanReport, WorkPlanner } from './planner.ts';

type JobReport = WorkPlanReport & { readonly failed: readonly TaskId[] };

/**
 * The same job runs the independent sweep to completion before starting the planner. Preview stays read-only: it shows what the
 * NEXT tick does, so `failed` is a dry run of the sweep (the rows it would fail) and `plan.failed` is Part D's own list.
 */
export class WorkPlanJob {
  constructor(
    private readonly deadlines: DeadlineSweep,
    private readonly planner: WorkPlanner,
  ) {}

  async preview(): Promise<JobReport> {
    const [sweep, shown] = await Promise.all([this.deadlines.preview(), this.planner.preview()]);
    const problems = [sweep.problem, shown.problem].filter(problem => problem !== undefined);
    return { ...shown, ...(problems.length === 0 ? {} : { problem: problems.join('; ') }), failed: sweep.failed };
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
