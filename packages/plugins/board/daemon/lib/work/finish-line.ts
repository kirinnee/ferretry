/**
 * HOW A PLANNED JOB ENDS WHEN NO ROUNDS BUILD IT. The rounds move their task to built themselves; where none run (no loop was decided, or
 * Loops is off) its ferret does, with one command. A done moves nothing then, so the task stayed in Doing and the owner got no result: the
 * command is named when the plan gets its yes, and again when a done comes while the task still stands at work. A merge moves no task either: a
 * plan that says "merged green" is finished the same way, after its pull request is merged.
 */
import type { Task } from '../../../contract/index.ts';
import { asksMergedGreen, finishCommand } from './github-moves.ts';
import { needsRounds } from './needs-rounds.ts';

export { finishCommand };

/** Whether its own ferret finishes the task by that command. A quick task ends with its done. */
export const finishedByHand = (task: Pick<Task, 'work'>, withoutRounds: boolean): boolean =>
  withoutRounds && needsRounds(task);

/** What its ferret reads of it with the yes. Where it said the move before (`on-merge.ts`), the Board makes it at the merge. */
export const finishWords = (task: Pick<Task, 'id' | 'work'>): string =>
  asksMergedGreen(task.work.spec?.markdown)
    ? `Open its pull request and see it merged green, then finish it with ${finishCommand(task)}, unless your own \`fy task on-merge\` has moved it by then.`
    : `When it is built and checked, finish it with ${finishCommand(task)}.`;
