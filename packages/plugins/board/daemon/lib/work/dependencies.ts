/**
 * WHAT A WORK TASK STILL WAITS ON: the ONE reading of its dependencies that the stage service (a person's move) and the
 * GitHub move (a green merge) both ask, inside the write and of the task that write holds. It is the board's own
 * `blockedBy` over the task's neighbourhood, so a Work blocker is done by its Work facts (`workBlockerDone`) and an old
 * one by its lane, exactly as the lane move judges it.
 *
 * A caller that reads the task first and writes later can be overtaken by a `depend` in between; asking from inside the
 * write, on the task as it is stored at that instant, closes that gap and leaves the two writers unable to disagree.
 */
import type { BoardProjectId, LaneSet, Task, TaskRef } from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { BoardIndex, blockedBy, type LaneSets } from '../board/graph.ts';
import type { BoardStore, LaneSetSource } from '../board/ports.ts';

/** What the dependency rule reads: the neighbourhood of a task, the lanes of the boards in it, and this machine's id. */
export interface DependencyPorts {
  readonly store: Pick<BoardStore, 'neighbourhood'>;
  readonly lanes: Pick<LaneSetSource, 'laneSet'>;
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
  const found = await Promise.all(
    [...new Set(around.map(card => card.projectId))].map(
      async (project: BoardProjectId) => [project, await ports.lanes.laneSet(project)] as const,
    ),
  );
  const laneSets: LaneSets = new Map<BoardProjectId, LaneSet>(
    found.flatMap(([project, laneSet]) => (laneSet === null ? [] : [[project, laneSet] as const])),
  );
  return blockedBy(task, index, laneSets).map(ref => ({ ref }));
};

/** {@link waitingOn} bound to its ports, for a writer that is handed only the task it holds (the GitHub move). */
export const waitingBy =
  (ports: DependencyPorts) =>
  async (task: Task): Promise<readonly Waiting[]> =>
    await waitingOn(task, ports);
