import type { PlacesApi } from '@ferretry/core-asks/contract';
import type { LaunchPart, LaunchPartSource, StartDecideInput } from '@ferretry/core-ferrets/contract';
import type { Task, TaskId, TaskRef } from '../../../contract/index.ts';

/** The id of the part, as a launch record names it. */
export const BORDER_PART = 'board-task-borders';

/** Starts remembered at once; the oldest goes first. */
const MAX_STARTING = 200;

/**
 * The task a ferret is being started on. It becomes the ferret's own task only AFTER its first launch (`ferret.started`, or the Board's own
 * start), and the launch must already know it: `start.decide` names both, before the launch.
 */
export class StartingTasks {
  readonly #tasks = new Map<string, TaskId>();

  /** Notes the task a start names; a start that names none changes nothing. */
  note(input: Pick<StartDecideInput, 'ferret' | 'card'>): void {
    if (input.card === undefined) return;
    this.#tasks.delete(input.ferret);
    this.#tasks.set(input.ferret, input.card as TaskId);
    const [oldest] = this.#tasks.keys();
    if (this.#tasks.size > MAX_STARTING && oldest !== undefined) this.#tasks.delete(oldest);
  }

  of(ferret: string): TaskId | undefined {
    return this.#tasks.get(ferret);
  }
}

export interface BorderPorts {
  /** The task the ferret works on; `null` for none. */
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  /** The task it is being started on, while it has none yet. */
  readonly startingOn: (ferret: string) => TaskId | undefined;
  readonly get: (id: TaskId) => Promise<Pick<Task, 'id' | 'projectId' | 'assignee'> | undefined>;
  readonly places: Pick<PlacesApi, 'border'>;
}

/**
 * WHAT OTHER PLUGINS TELL THE FERRET OF A TASK AT ITS START (`border` of the general places): a part of its own beside the start text, only for
 * a ferret that has a task and only when a plugin has something to say about that task. Asked anew at every launch, so a restart carries what
 * holds then. An addition: a read that fails leaves it out (Ferrets skips a source that throws) and the ferret starts as without it.
 */
export const borderLaunchSource = (ports: BorderPorts): LaunchPartSource => ({
  parts: async (spec): Promise<readonly LaunchPart[]> => {
    const own = (await ports.focusOf(spec.ferret))?.id;
    const id = own ?? ports.startingOn(spec.ferret);
    const task = id === undefined ? undefined : await ports.get(id);
    // The task it was started on is its own by now and it works on none: that work is over, and its border with it.
    if (task === undefined || (own === undefined && task.assignee === spec.ferret)) return [];
    const text = await ports.places.border({ kind: 'task', id: task.id, project: task.projectId }, 'work');
    return text === undefined ? [] : [{ kind: 'instruction', id: BORDER_PART, text }];
  },
});
