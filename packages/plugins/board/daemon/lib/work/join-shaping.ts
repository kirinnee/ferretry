/** A planning view of stored shaping facts. No task is advanced or written by a preview. */
import {
  nextPhase,
  phaseContextOf,
  specApproved,
  type Task,
  type TaskId,
  type WorkBlock,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { taskCategory } from '../board/graph.ts';
import { childFinished, holdsOf } from './holds.ts';
import type { JoinBoard } from './join.ts';
import { specFactsOf, stagedWork, trackedDiscovery } from './stage-rules.ts';
import { isEligible, unitTasksOf } from './units.ts';

export const joinFinished = (task: Task, board: JoinBoard): boolean =>
  childFinished(task, taskCategory(task, board.laneSets) === 'closed');

export const joinHolds = (task: Task, board: JoinBoard) => {
  const fanned = task.work?.discovery?.outcome;
  const ids = fanned?.outcome === 'fanned-out' ? fanned.children : [];
  return holdsOf(
    task,
    board.index.children(task.id),
    ids,
    ids.flatMap(id => board.index.get({ id }) ?? []),
    child => taskCategory(child, board.laneSets) === 'closed',
  );
};

/** Descendants are traversed through finished ancestors, but canonical completion decides which still need shaping. */
export const joinMembers = (intent: TaskId, board: JoinBoard): readonly TaskId[] => {
  const members = new Set([intent]);
  for (const id of members) for (const child of board.index.children(id)) members.add(child.id);
  return [...members].filter(id => id === intent || !joinFinished(board.index.get({ id }) as Task, board));
};

/** Where a completely shaped task will enter W2. Live waits still hold the real task at spec, and are reported separately. */
export function joinPlacement(task: Task, board: JoinBoard, now: string): WorkBlock {
  const work = task.work;
  if (work?.triage === undefined || work.spec === undefined || !specApproved(work))
    throw new BoardError(
      'invalid',
      `&${task.id} needs stored triage, cleared discovery and an approved spec before joining`,
    );
  const tracked = trackedDiscovery(task, work, work.triage);
  if (!tracked.ok) throw new BoardError(tracked.error.code, tracked.error.message);
  const context = phaseContextOf(work.triage, {
    ...specFactsOf(work),
    resumeTo: work.resumeTo ?? null,
    assumptions: tracked.value.assumptions,
    discoveryOutcome: tracked.value.outcome,
  });
  const target = nextPhase('spec', context) as 'plans' | 'work';
  // A prospective planning view, never a stage write: dependencies are not pretended to have finished.
  const planned = stagedWork(
    { ...task, work: { ...work, stage: 'spec' } },
    { stage: target },
    now,
    [],
    joinHolds(task, board),
  );
  if (!planned.ok) throw new BoardError(planned.error.code, planned.error.message);
  if (work.stage !== 'spec' && !isEligible(unitTasksOf([task])[0]?.stage ?? work.stage))
    throw new BoardError('invalid', `&${task.id} is at ${work.stage}: finish shaping it before joining`);
  return planned.value.work;
}
