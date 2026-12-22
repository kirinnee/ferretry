/**
 * WHAT A WORK TASK STILL WAITS ON: the ONE reading of its dependencies that the stage service (a person's move) and the
 * GitHub move (a green merge) both ask, inside the write and of the task that write holds. It is the board's own
 * `blockedBy` over the task's neighbourhood, so a Work blocker is done by its Work facts (`workBlockerDone`).
 *
 * A caller that reads the task first and writes later can be overtaken by a `depend` in between; asking from inside the
 * write, on the task as it is stored at that instant, closes that gap and leaves the two writers unable to disagree.
 */
import type { Task, TaskRef } from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { BoardIndex, blockedBy } from '../board/graph.ts';
import type { BoardStore } from '../board/ports.ts';

/** What the dependency rule reads: the neighbourhood of a task and this machine's id. */
export interface DependencyPorts {
  readonly store: Pick<BoardStore, 'neighbourhood'>;
  readonly machineId: () => string | undefined;
}

/** One dependency still holding a task back. (What a triage or a discovery holds a task for is `holds.ts`, never an edge.) */
export interface Waiting {
  readonly ref: TaskRef;
}

/** The dependencies of `task` that are not done, in the order the task lists them. Empty (and nothing read) without any. */
export const waitingOn = async (task: Task, ports: DependencyPorts): Promise<readonly Waiting[]> => {
  if (task.dependsOn.length === 0) return [];
  const machineId = ports.machineId();
  if (machineId === undefined) throw new BoardError('invalid', 'the daemon identity is not open yet');
  const around = await ports.store.neighbourhood(task.id);
  const index = new BoardIndex(around, machineId);
  return blockedBy(task, index).map(ref => ({ ref }));
};
