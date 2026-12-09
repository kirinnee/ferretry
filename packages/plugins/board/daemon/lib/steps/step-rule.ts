/**
 * WHAT A STEP IS TO THE BOARD (docs: Work plan §2.2): a ferret's own bookkeeping, a private task. It is never on a lane
 * page or in the board count, it is archived WITH its ferret whatever its state, and it NEVER keeps a ferret live: only
 * a public task (a task a person asked for) does. Otherwise an unfinished step would keep its ferret live and the live
 * ferret would keep the step live, for ever (rv1 H7).
 */
import type { Task } from '../../../contract/index.ts';
import { type VisibilityFacts, taskVisibility } from '../board/visibility.ts';

/** Whether a task is a step: a private task. Pure and total. */
export const isStepTask = (task: VisibilityFacts): boolean => taskVisibility(task) === 'private';

/** Whether a task can hold its ferret in the live set (only a task, never a step). Pure and total. */
export const holdsFerretLive = (
  task: Pick<Task, 'ask' | 'askedBy' | 'parent' | 'visibility' | 'visibilitySource'>,
): boolean => !isStepTask(task);
