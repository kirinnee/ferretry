/** Proposed retargets and claim writes on an owned task map. No store or effects port is available here. */
import type { BoardDependency, Task, TaskId } from '../../../contract/index.ts';
import type { WorkJoinImpact, WorkJoinInvalidation } from '../../../contract/work-join.ts';
import { convergeWaits } from '../board/converge-waits.ts';
import { BoardIndex, blockedBy } from '../board/graph.ts';
import { planClashes, queueBehindClashes } from '../board/clash-queue.ts';
import { cycleCheck, requireEventPossible } from './blocks-service.ts';
import { effectiveBlocks } from './holds.ts';
import { blockTargets } from './graph.ts';
import type { JoinBoard } from './join.ts';
import { joinFinished } from './join-shaping.ts';

export const copyBoard = (board: JoinBoard, cards: readonly Task[]): JoinBoard => ({
  ...board,
  index: new BoardIndex(cards, board.index.machineId),
});

/** Normalize only local references. A remote task with the same id is a different target. */
export function retarget(task: Task, marks: readonly WorkJoinInvalidation[], board: JoinBoard): Task {
  if (!task.dependsOn.some(row => board.index.isLocal(row.task) && marks.some(mark => mark.task === row.task.id)))
    return task;
  const rows = new Map<string, BoardDependency>();
  for (const row of task.dependsOn) {
    const mark = board.index.isLocal(row.task) ? marks.find(item => item.task === row.task.id) : undefined;
    const next = board.index.isLocal(row.task) ? { ...row, task: { id: mark?.by ?? row.task.id } } : row;
    const key = `${next.task.machineId ?? board.index.machineId}:${next.task.id}`;
    const previous = rows.get(key);
    rows.set(key, previous === undefined ? next : convergeWaits(previous, next));
  }
  return { ...task, dependsOn: [...rows.values()] };
}

/** The canonical whole-graph cycle rule, including spec-stage/cross-project/derived-freed/recorded holds. */
export function joinCycles(board: JoinBoard, changed: ReadonlySet<TaskId>): WorkJoinImpact['refused'] {
  const check = cycleCheck(board.index);
  for (const task of board.index.cards) {
    if (!changed.has(task.id)) continue;
    for (const on of blockTargets(effectiveBlocks(task, board.index), id => board.index.get({ id }) !== undefined)) {
      const loop = check(task.id, { id: on });
      if (loop !== null) return [{ task: task.id, reason: 'cycle', message: loop }];
    }
    for (const row of task.dependsOn) {
      const target = board.index.get(row.task);
      if (target !== undefined) requireEventPossible(target, row.until, row.freedBy);
    }
  }
  return [];
}

/** Ask the real queue, then apply its actual immutable claim write to the copy. */
export function joinQueue(
  board: JoinBoard,
  before: JoinBoard,
  now: string,
): {
  board: JoinBoard;
  clashes: WorkJoinImpact['clashes'];
  files: ReadonlySet<string>;
  refused: WorkJoinImpact['refused'];
} {
  let copy = board;
  const clashes: WorkJoinImpact['clashes'] = [];
  const files = new Set<string>();
  for (const task of board.index.cards) {
    if (joinFinished(task, copy)) continue;
    const current = copy.index.get({ id: task.id }) as Task;
    const plan = planClashes(current, current.files, copy.index, copy.laneSets);
    const original = before.index.get({ id: task.id });
    const old =
      plan.unqueued.length === 0 || original === undefined
        ? []
        : planClashes(original, original.files, before.index, before.laneSets).unqueued;
    const newRefusal = plan.unqueued.find(
      item => !old.some(prior => prior.card.id === item.card.id && prior.why === item.why),
    );
    for (const item of [...plan.waits, ...plan.unqueued])
      clashes.push({ task: task.id, on: item.card.id, ours: item.ours, theirs: item.theirs });
    if (newRefusal !== undefined)
      return {
        board: copy,
        clashes,
        files,
        refused: [
          {
            task: task.id,
            reason: newRefusal.why.includes('already waits') ? 'cycle' : 'refused',
            message: newRefusal.why,
          },
        ],
      };
    for (const item of plan.waits) files.add(`${task.id}:${item.card.id}`);
    const queued = queueBehindClashes(current, current.files, { index: copy.index, laneSets: copy.laneSets, now });
    if (queued !== current)
      copy = copyBoard(
        copy,
        copy.index.cards.map(row => (row.id === task.id ? queued : row)),
      );
  }
  return { board: copy, clashes, files, refused: [] };
}

export const joinWaits = (board: JoinBoard): ReadonlyMap<string, { task: TaskId; on: TaskId }> =>
  new Map(
    board.index.cards.flatMap(task =>
      blockedBy(task, board.index, board.laneSets)
        .filter(ref => board.index.isLocal(ref) && board.index.get(ref) !== undefined)
        .map(ref => [`${task.id}:${ref.id}`, { task: task.id, on: ref.id }] as const),
    ),
  );
