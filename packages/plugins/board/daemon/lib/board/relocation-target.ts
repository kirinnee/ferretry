/**
 * Where a lane removal sends one task: the lane `moves` names for the lane it sits in, or `undefined` when it stays.
 * A task of another project, a task that is gone, and a Work task all stay: a Work task's lane is derived from its stage,
 * so a project lane going away changes nothing about where it stands. Pure; asked once in the scan and again inside the
 * serialized write, because a task may have become a Work task in between.
 */
import type { BoardProjectId, Task } from '../../../contract/index.ts';

export const relocationTarget = (
  task: Task | undefined,
  projectId: BoardProjectId,
  moves: Readonly<Record<string, string>>,
): string | undefined =>
  task === undefined || task.projectId !== projectId || task.work !== undefined ? undefined : moves[task.laneId];
