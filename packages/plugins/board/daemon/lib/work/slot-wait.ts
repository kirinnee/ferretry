/**
 * A TASK THAT WAITS FOR A SLOT (docs/board.md "A done while the task waits for a slot"). Between a ferret's end and its done the planner may find the project full
 * and put the task into `stalled`, on its way back to work. For a done that is still a task at work: read otherwise, the done is only a note, the task
 * never ends and nobody hears what was found. One the owner holds, or one that returns elsewhere, does not wait for a slot.
 */
import type { Task } from '../../../contract/index.ts';

/** How the planner's note begins that puts a task there. */
export const SLOT_WAIT_PREFIX = 'waiting for a slot: ';

export const waitsForSlot = (task: Pick<Task, 'dropped' | 'work'>): boolean =>
  task.dropped === null &&
  task.work.stage === 'stalled' &&
  task.work.resumeTo === 'work' &&
  task.work.ownerHold === undefined;

/** Whether an open start has waited for room on the computer: only such a one has a next time and no try counted (`reconciler.ts`). */
export const waitsForRoom = (intent: Task['work']['intent']): boolean =>
  intent !== undefined && intent.outcome === undefined && intent.attempt === 0 && intent.nextAt !== undefined;

/** The task as it stands without the wait; any other task as it is. */
export const backAtWork = (task: Task): Task => {
  if (!waitsForSlot(task)) return task;
  const { resumeTo: _work, ...work } = task.work;
  return { ...task, work: { ...work, stage: 'work' } };
};
