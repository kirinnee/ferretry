/**
 * WHEN A HELPER'S FERRET HAS ENDED (docs/board.md § A helper has ended): a task handed to another ferret, whose ferret is gone
 * while the task is still being worked. These are the pure facts the board sweep reads. Nothing here moves a task: its lead is told, and
 * takes it or hands it on.
 */
import type { TaskView } from '../../../contract/index.ts';
import { presenceOf, type FerretRoster } from './activity.ts';
import { restCategory } from './graph.ts';

/** How long a helper must have been gone before its lead is told: a ferret that blinks has not ended. */
export const HELPER_ENDED_GRACE_MS = 2 * 60_000;

/**
 * A task at a stage the SCHEDULER owns (`work`, and `stalled` on its way back or handed to its lead) WHILE DISPATCH IS ON: the
 * dispatcher replaces the holder or hands the task back, so nobody is told that its helper is gone. While dispatch is off nothing
 * is the scheduler's.
 */
const ownedByScheduler = (task: Pick<TaskView, 'work'>, dispatching: boolean): boolean =>
  dispatching && (task.work.stage === 'work' || task.work.stage === 'stalled');

/** A task its helper left: `ferret` has ended and still has it. */
export interface LeftWith {
  readonly task: TaskView;
  readonly ferret: string;
}

/** The task as one its helper left behind, or `null`: nobody else has it, it is not being worked, or its ferret is there (or cannot be read). */
export const leftWith = (
  task: TaskView,
  roster: FerretRoster,
  nowMs: number,
  dispatching: boolean,
): LeftWith | null => {
  if (task.assignee === null || task.assignee === task.owner || ownedByScheduler(task, dispatching)) return null;
  if (restCategory(task) !== 'active' || presenceOf(roster, task.assignee) !== 'dead') return null;
  const touched = Date.parse(task.lastTouchedAt ?? task.createdAt);
  return Number.isNaN(touched) || nowMs - touched >= HELPER_ENDED_GRACE_MS ? { task, ferret: task.assignee } : null;
};
