/** Proposed retargets and claim writes on an owned task map. No store or effects port is available here. */
import { factsOf, type BoardDependency, type Task, type TaskId } from '../../../contract/index.ts';
import type { WorkJoinImpact, WorkJoinInvalidation } from '../../../contract/work-join.ts';
import { convergeWaits } from '../board/converge-waits.ts';
import { BoardIndex, dependencyStatus } from '../board/graph.ts';
import { planClashes, queueBehindClashes, scanClashes } from '../board/clash-queue.ts';
import { cycleCheck, requireEventPossible } from './blocks-service.ts';
import { effectiveBlocks, recordedHolds } from './holds.ts';
import { blockTargets } from './graph.ts';
import type { JoinBoard } from './join.ts';
import { joinFinished } from './join-shaping.ts';

export const copyBoard = (board: JoinBoard, cards: readonly Task[]): JoinBoard => ({
  ...board,
  index: new BoardIndex(cards, board.index.machineId),
});

/** Re-ask the canonical implication rule after each absorption: a third condition can absorb both previous ones. */
const collapseWaits = (rows: BoardDependency[], target: Task | undefined): readonly BoardDependency[] => {
  for (let i = 0; i < rows.length; i += 1)
    for (let j = i + 1; j < rows.length; j += 1) {
      const joined = convergeWaits(rows[i]!, rows[j]!, target);
      if (joined.length === 1) {
        rows[i] = joined[0]!;
        rows.splice(j, 1);
        return collapseWaits(rows, target);
      }
    }
  return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
};

/** Normalize only local references. A remote task with the same id is a different target. */
export function retarget(
  task: Task,
  marks: readonly WorkJoinInvalidation[],
  board: JoinBoard,
): { task: Task; refused: WorkJoinImpact['refused'] } {
  if (!task.dependsOn.some(row => board.index.isLocal(row.task) && marks.some(mark => mark.task === row.task.id)))
    return { task, refused: [] };
  const rows = new Map<string, BoardDependency[]>();
  for (const row of task.dependsOn) {
    const mark = board.index.isLocal(row.task) ? marks.find(item => item.task === row.task.id) : undefined;
    const next = board.index.isLocal(row.task) ? { ...row, task: { id: mark?.by ?? row.task.id } } : row;
    const key = `${next.task.machineId ?? board.index.machineId}:${next.task.id}`;
    rows.set(key, [...(rows.get(key) ?? []), next]);
  }
  const refused: WorkJoinImpact['refused'] = [];
  const dependsOn = [...rows.values()].flatMap(group => {
    const target = group[0]!.task;
    const kept = collapseWaits(group, board.index.get(target));
    if (kept.length > 1)
      refused.push({
        task: task.id,
        reason: 'refused',
        message: `${kept.length === 2 ? 'two' : String(kept.length)} independent conditions on ${target.id}; resolve them before replacing`,
      });
    return kept;
  });
  return { task: { ...task, dependsOn }, refused };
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
    const plan = scanClashes(current, current.files, copy.index, copy.laneSets);
    const original = before.index.get({ id: task.id });
    const old =
      plan.unqueued.length === 0 || original === undefined
        ? []
        : planClashes(original, original.files, before.index, before.laneSets).unqueued;
    const newRefusal = plan.unqueued.find(
      item => !old.some(prior => prior.card.id === item.card.id && prior.why === item.why),
    );
    // Every clash the claims make, the ones the task already waits behind (or waived) too: which writes are needed is another question.
    for (const item of [...plan.waits, ...plan.unqueued, ...plan.settled])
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
    // A clash the queue's own wait already settles is a file wait too: only a wait the claims wrote is labelled so, never a person's.
    for (const item of plan.settled)
      if (factsOf(current).claimWaits.some(wait => wait.id === item.card.id)) files.add(`${task.id}:${item.card.id}`);
    const queued = queueBehindClashes(current, current.files, { index: copy.index, laneSets: copy.laneSets, now });
    if (queued !== current)
      copy = copyBoard(
        copy,
        copy.index.cards.map(row => (row.id === task.id ? queued : row)),
      );
  }
  return { board: copy, clashes, files, refused: [] };
}

/** One wait the board holds: a stored dependency row, or a hold a Work block records (never a stored edge). */
export interface JoinWait {
  readonly task: TaskId;
  readonly on: TaskId;
  /** The machine of the task waited on, when it is not this one. */
  readonly machineId?: string;
  readonly kind: 'dependency' | 'hold';
  /** It can never be freed: the task waited on is missing, dropped, superseded or failed. */
  readonly dangling: boolean;
}

/**
 * Every wait still holding a task, from the board's own facts: the dependency rows (a remote or missing target included, with its full
 * identity) and the recorded Work holds the tasks' blocks keep. The key carries the machine and the kind: two tasks of one id on
 * different machines are different waits.
 */
export const joinWaits = (board: JoinBoard): ReadonlyMap<string, JoinWait> =>
  new Map(
    board.index.cards.flatMap(task => [
      ...task.dependsOn.flatMap(row => {
        const status = dependencyStatus(row, board.index, board.laneSets);
        if (status === 'freed') return [];
        const remote = !board.index.isLocal(row.task);
        const wait: JoinWait = {
          task: task.id,
          on: row.task.id,
          ...(remote ? { machineId: row.task.machineId as string } : {}),
          kind: 'dependency',
          dangling: !remote && status === 'dangling',
        };
        return [[`${task.id}:${wait.machineId ?? ''}:${row.task.id}:dependency`, wait] as const];
      }),
      // The edge a closed legacy child keeps for the cycle rule is not a wait that still holds: only a child the lane-aware completion
      // (the one the pending hold uses) does not call finished is listed, and one that cannot be read is a dangling wait.
      ...recordedHolds(task, board.index).flatMap(held => {
        const child = board.index.get(held);
        if (child !== undefined && joinFinished(child, board)) return [];
        const wait: JoinWait = { task: task.id, on: held.id, kind: 'hold', dangling: child === undefined };
        return [[`${task.id}::${held.id}:hold`, wait] as const];
      }),
    ]),
  );
