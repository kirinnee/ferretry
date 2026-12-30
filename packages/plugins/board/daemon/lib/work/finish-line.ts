/**
 * HOW A PLANNED JOB ENDS WHEN NO ROUNDS BUILD IT. The rounds move their task to built themselves; where none run (no loop was decided, or
 * Loops is off) its ferret does, with one command. A done moves nothing then, so the task stayed in Doing and the owner got no result: the
 * command is named when the plan gets its yes, and again when a done comes while the task still stands at work.
 */
import type { Task } from '../../../contract/index.ts';
import { asksMergedGreen, finishCommand } from './github-moves.ts';
import { needsRounds } from './needs-rounds.ts';

export { finishCommand };

/** Whether its own ferret finishes the task by that command. A quick task ends with its done, and a plan that says "merged green" with its merge. */
export const finishedByHand = (task: Pick<Task, 'work'>, withoutRounds: boolean): boolean =>
  withoutRounds && needsRounds(task) && !asksMergedGreen(task.work.spec?.markdown);
