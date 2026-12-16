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

/** One dependency still holding a task back, and whether it is the mitigation this very task's emergency made. */
export interface Waiting {
  readonly ref: TaskRef;
  /** The blocker is a task made to mitigate THIS task's emergency (its stored origin names this task). */
  readonly mitigation: boolean;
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
  return blockedBy(task, index, laneSets).map(ref => {
    const origin = index.get(ref)?.work?.origin;
    return { ref, mitigation: origin?.kind === 'mitigation' && origin.of === task.id };
  });
};
