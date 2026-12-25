/**
 * HOW A PLANNED JOB ENDS WHEN NO ROUNDS BUILD IT. The rounds move their task to built themselves; where none run (no loop was decided, or
 * Loops is off) its ferret does, with one command. A done moves nothing then, so the task stayed in Doing and the owner got no result: the
 * command is named when the plan gets its yes, and again when a done comes while the task still stands at work.
 */
import type { Task } from '../../../contract/index.ts';
import { asksMergedGreen } from './github-moves.ts';
import { needsRounds } from './needs-rounds.ts';
import type { ReviewStanding } from './review-gate.ts';

/** The command that finishes a job. */
export const finishCommand = (task: Pick<Task, 'id'>): string =>
  `\`fy task stage ${task.id} built --reason "<what you checked>"\``;

/** Whether its own ferret finishes the task by that command. A quick task ends with its done, and a plan that says "merged green" with its merge. */
export const finishedByHand = (task: Pick<Task, 'work'>, withoutRounds: boolean): boolean =>
  withoutRounds && needsRounds(task) && !asksMergedGreen(task.work.spec?.markdown);

/** What a done leaves unsaid on a planned job that still stands at work, or `null` when it is no such job. A job with no plan is told to write one, elsewhere. */
export const doneButAtWork = (task: Task, standing: ReviewStanding): string | null =>
  task.work.stage === 'work' &&
  task.work.spec !== undefined &&
  finishedByHand(task, standing.kind === 'off' || standing.kind === 'no-loop')
    ? `when it is built and checked, finish it with ${finishCommand(task)}`
    : null;
