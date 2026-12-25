import type { PlacesApi } from '@ferretry/core-asks/contract';
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { Task, TaskId, TaskRef } from '../../../contract/index.ts';

/** The id of the part, as a launch record names it. */
export const BORDER_PART = 'board-task-borders';

export interface BorderPorts {
  /** The task the ferret works on; `null` for none. */
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly get: (id: TaskId) => Promise<Pick<Task, 'id' | 'projectId'> | undefined>;
  readonly places: Pick<PlacesApi, 'border'>;
}

/**
 * WHAT OTHER PLUGINS TELL THE FERRET OF A TASK AT ITS START (`border` of the general places): a part of its own beside the start text, only for
 * a ferret that has a task and only when a plugin has something to say about that task. Asked anew at every launch, so a restart carries what
 * holds then. An addition: a read that fails leaves it out (Ferrets skips a source that throws) and the ferret starts as without it.
 */
export const borderLaunchSource = (ports: BorderPorts): LaunchPartSource => ({
  parts: async (spec): Promise<readonly LaunchPart[]> => {
    const focus = await ports.focusOf(spec.ferret);
    const task = focus === null ? undefined : await ports.get(focus.id);
    if (task === undefined) return [];
    const text = await ports.places.border({ kind: 'task', id: task.id, project: task.projectId }, 'work');
    return text === undefined ? [] : [{ kind: 'instruction', id: BORDER_PART, text }];
  },
});
