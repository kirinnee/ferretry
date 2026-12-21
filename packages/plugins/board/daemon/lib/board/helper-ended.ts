/**
 * WHEN A HELPER'S FERRET HAS ENDED (docs/board.md § A finished helper's task goes back to its lead): a task with a parent
 * is a lead's bookkeeping for one piece of work. These are the pure facts the board sweep and the return-to-lead rule read:
 * how long a ferret must have been gone, whether the task has a PR of its own, whether it is a helper's, and whether the
 * scheduler owns its holder. Nothing here moves a task: a task finishes by its stage.
 */
import { type Task, isSubTask } from '../../../contract/index.ts';
import { livePrs } from '../../../contract/pr-selection.ts';

/** How long a sub-card's ferret must have been gone before the board calls its work ended. */
export const HELPER_ENDED_GRACE_MS = 2 * 60_000;

const hasOpenPr = (task: Pick<Task, 'links' | 'work'>): boolean => livePrs(task).some(pr => pr.state === 'open');
const hasMergedPr = (task: Pick<Task, 'links' | 'work'>): boolean => livePrs(task).some(pr => pr.state === 'merged');

/** Whether the task has no PR that is open or merged: a review or research helper, or work that shipped nothing. */
export const isPrFreeHelper = (task: Pick<Task, 'links' | 'work'>): boolean => !hasOpenPr(task) && !hasMergedPr(task);

/**
 * A task at a stage the SCHEDULER owns (`work`, and `stalled` on its way back or handed to its lead) WHILE DISPATCH IS ON: the
 * dispatcher replaces the holder or hands the task back, so a helper that is gone never reads as "finished" and the sweep never
 * hands it back. **While dispatch is off nothing is the scheduler's**: nobody handles an ended helper but the sweep, exactly as
 * before dispatch existed. At every other stage (`spec`, `discovery`, `built`, ...) the scheduler starts nothing, so the sweep's
 * return-to-lead rule applies as for any task. `dispatching` is the effective `work.dispatch` switch, always passed.
 */
export const ownedByScheduler = (task: { readonly work: { readonly stage: string } }, dispatching: boolean): boolean =>
  dispatching && (task.work.stage === 'work' || task.work.stage === 'stalled');

/** A sub-card handed to another ferret: a helper's task, never the lead's own bookkeeping. */
export const isHandedHelper = (task: Pick<Task, 'parent' | 'assignee' | 'owner'>): boolean =>
  isSubTask(task) && task.assignee !== null && task.assignee !== task.owner;
