/**
 * The ONE rule of a deadline fail (Work wiring E5): a pure function over a task's OWN row and the clock.
 *
 * A task fails when its deadline has passed and it is not finished for its kind. The row's own facts are all it reads: the
 * kind (through the stage a kind reaches), the stage, `resumeTo`, the deadline and the instant. No roster, lane set, dependency,
 * ask or spend is an input, so no fact that can race a plan, or be unreadable, can make a fail wrong or stop one: a deadline
 * overrides every wait.
 *
 * Which stages: `work` (a ready or running task) and `stalled`, WHATEVER it returns to. The move table allows `stalled -> failed`
 * from every stalled task (`allowedMoves`), and the Work model says a deadline that passes "while stalled or running" fails the
 * task, so a stall that returns to the spec or the plans fails as a stall that returns to `work` does. A stall's resume ownership
 * is unchanged by this: only a stall that returns to `work` is the scheduler's to clear (`decisionOf`); a fail writes the same
 * `failed` stage for every stall and drops its `resumeTo` as it always did.
 *
 * Which are finished for their kind: `done` for every kind, and `built` and `proven` for a make task (its work is delivered; the
 * proof is a check, not more work). A task of another kind never stands on `built` or `proven`. A task in an earlier phase
 * (triage, discovery, spec, plans) holds a lead's attention, not a started job, so its deadline is not this job's to judge. A
 * `parked`, `superseded`, `dropped` or `failed` task has already left the schedule.
 */
import { type Instant, InstantSchema } from '@ferretry/std';
import { isPastDeadline } from './scheduler.ts';
import type { WorkTask } from './to-scheduler.ts';

/** The stages a deadline is judged at: the ones a job runs from, or waits at to run. */
const JUDGED_STAGES: readonly string[] = ['work', 'stalled'];

/** Whether this task's deadline has passed at `now` while it is unfinished: the task fails. Total: a deadline that is no instant fails nothing. */
export const deadlineLapsed = (task: WorkTask, now: Instant): boolean => {
  const { work } = task;
  if (task.dropped !== null || work.deadline === undefined || !JUDGED_STAGES.includes(work.stage)) return false;
  const due = InstantSchema.safeParse(work.deadline);
  return due.success && isPastDeadline(due.data, now);
};
