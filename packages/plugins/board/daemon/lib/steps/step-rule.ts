/**
 * WHAT A STEP IS TO THE BOARD (docs: Work plan §2.2): a ferret's own bookkeeping, a private task that no person asked
 * for. It is never on a lane page or in the board count, it is archived WITH its ferret whatever its state, and it NEVER
 * keeps a ferret live: only a public task (a task a person asked for) does. Otherwise an unfinished step would keep its
 * ferret live and the live ferret would keep the step live, for ever (rv1 H7).
 *
 * A private task a person asked for (a sub-card of the owner's ask, or an ask the owner made private) is NOT a step: it
 * is the owner's work, so a ferret's archive never touches it and it keeps its ferret live (B4 fix1 M3). The SQL twin of
 * this rule is `NOT_PERSON_ASKED` in `retention-db.ts`.
 */
import type { Task } from '../../../contract/index.ts';
import { taskAskedBy } from '../board/origin.ts';
import { type VisibilityFacts, taskVisibility } from '../board/visibility.ts';

/** Whether a person asked for the task (the stored fact, else the ask's source). Pure and total. */
const personAsked = (task: Pick<Task, 'ask' | 'askedBy'>): boolean => (task.askedBy ?? taskAskedBy(task)) === 'person';

/** Whether a task is a step: private, and not one a person asked for. Pure and total. */
export const isStepTask = (task: VisibilityFacts): boolean => taskVisibility(task) === 'private' && !personAsked(task);

/** Whether a task can hold its ferret in the live set (only a task, never a step). Pure and total. */
export const holdsFerretLive = (
  task: Pick<Task, 'ask' | 'askedBy' | 'parent' | 'visibility' | 'visibilitySource'>,
): boolean => !isStepTask(task);
