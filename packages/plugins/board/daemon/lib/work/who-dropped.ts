/**
 * WHO DROPPED A TASK, as far as anything says: the row kept beside the drop (it counts only for the drop the task wears), else the story of the task
 * (a window: after some notes the drop is not in it any more), else nobody. A drop nobody can name is the owner's to undo, because it may be one the owner
 * made before the row was kept. Pure: one task and the row in, who out. Both doors that take a task out of a drop ask this and nothing else.
 */
import type { Task } from '../../../contract/index.ts';
import type { DroppedBy } from '../board/ports.ts';

/** Who dropped it: `unknown` when the row is missing and the story does not hold the drop any more. */
export type Dropper = DroppedBy | { readonly kind: 'unknown' };

export const dropperOf = (task: Task, row: DroppedBy | undefined): Dropper => {
  if (row !== undefined) return row;
  const actor = task.history.findLast(event => event.type === 'dropped')?.actor;
  if (actor === undefined) return { kind: 'unknown' };
  return actor.kind === 'ferret' ? { kind: 'ferret', ferret: actor.ferret } : { kind: actor.kind };
};
