/** W4: simulate a shaped intent on a full board copy, then diff the canonical rules' answers. */
import type { RoundRole, TaskId, WorkBlock } from '../../../contract/index.ts';
import type {
  WorkJoinImpact,
  WorkJoinInvalidation,
  WorkJoinReplacement,
  WorkJoinTrainMove,
} from '../../../contract/work-join.ts';
import { claimsClash } from '../board/clash-queue.ts';
import { BoardError } from '../board/errors.ts';
import { type BoardIndex, type LaneSets } from '../board/graph.ts';
import { copyBoard, joinCycles, joinQueue, joinWaits, retarget } from './join-copy.ts';
import { joinFinished, joinMembers, joinPlacement } from './join-shaping.ts';
import { deriveUnits, unitTasksOf } from './units.ts';
import { occupancyOf } from './occupancy.ts';

export interface JoinBoard {
  readonly index: BoardIndex;
  readonly laneSets: LaneSets;
  readonly repoOrders: ReadonlyMap<string, readonly string[]>;
  /** Exact indexed W2 stage-read membership; referenced archived tasks remain graph facts, not planning members. */
  readonly unitIds: ReadonlySet<TaskId>;
  readonly unreadable: readonly TaskId[];
}
interface JoinProjection {
  readonly unreadable: readonly TaskId[];
  readonly positions: ReadonlyMap<string, { readonly url: string; readonly train: string }>;
}
/** W3 owns the async projection. Both calls receive the same snapshot instant and no writable port. */
export type JoinTrains = (board: JoinBoard, at: string) => Promise<JoinProjection>;
export interface JoinInput {
  readonly intent: TaskId;
  readonly board: JoinBoard;
  readonly running: ReadonlySet<string>;
  readonly roles?: readonly RoundRole[];
  readonly replaces: readonly WorkJoinReplacement[];
  readonly now: string;
}
const emptyImpact = (intent: TaskId): WorkJoinImpact => ({
  intent,
  refused: [],
  units: [],
  invalidations: [],
  waits: [],
  clashes: [],
  trains: [],
  approval: 'lead',
});
const trainMoves = (before: JoinProjection, after: JoinProjection): WorkJoinTrainMove[] =>
  [...new Set([...before.positions.keys(), ...after.positions.keys()])].sort().flatMap(pr => {
    const from = before.positions.get(pr);
    const to = after.positions.get(pr);
    return from?.train === to?.train
      ? []
      : [{ pr, url: (to ?? from)!.url, before: from?.train ?? null, after: to?.train ?? null }];
  });

export async function joinIntent(input: JoinInput, trains: JoinTrains): Promise<WorkJoinImpact> {
  const result = emptyImpact(input.intent);
  const board = copyBoard(
    input.board,
    [...input.board.index.cards].sort((a, b) => a.id.localeCompare(b.id)),
  );
  if (board.unreadable.length > 0)
    return { ...result, refused: board.unreadable.map(task => ({ task, reason: 'unreadable' })) };
  const root = board.index.get({ id: input.intent });
  if (root === undefined) return { ...result, refused: [{ task: input.intent, reason: 'missing' }] };
  if (joinFinished(root, board)) return { ...result, refused: [{ task: root.id, reason: 'finished' }] };
  const members = new Set(joinMembers(input.intent, board));
  const placement = new Map<TaskId, WorkBlock>();
  for (const id of members) {
    try {
      placement.set(id, joinPlacement(board.index.get({ id })!, board, input.now));
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      result.refused.push({ task: id, reason: 'unshaped', message: error.message });
    }
  }
  if (result.refused.length > 0) return result;
  const old = board.index.cards.filter(task => !members.has(task.id));
  const before = copyBoard(board, old);
  const units = deriveUnits(unitTasksOf(old.filter(task => board.unitIds.has(task.id))));
  const invalidations: WorkJoinInvalidation[] = [];
  const held = new Set(occupancyOf(board.index.cards, input.roles ?? [], input.running).map(row => row.task));
  for (const mark of input.replaces) {
    const victim = before.index.get({ id: mark.task });
    const author = board.index.get({ id: mark.by });
    const unit = units.find(item => item.tasks.includes(mark.task));
    if (
      victim === undefined ||
      author === undefined ||
      !members.has(author.id) ||
      unit === undefined ||
      mark.reason.trim() === ''
    )
      throw new BoardError(
        'invalid',
        `replacement &${mark.task} must name open work and an incoming author with a reason`,
      );
    if (
      mark.source === 'spec' &&
      !board.index.cards.some(
        task =>
          members.has(task.id) &&
          task.projectId === victim.projectId &&
          task.files.some(a => victim.files.some(b => claimsClash(a, b))),
      )
    )
      throw new BoardError('invalid', `spec replacement &${mark.task} needs overlapping file claims`);
    if (invalidations.some(item => item.task === mark.task)) continue;
    invalidations.push({
      ...mark,
      reason: mark.reason.trim(),
      unit: unit.id,
      running: unit.tasks.some(id => held.has(id)),
    });
  }
  const removed = new Set(invalidations.map(item => item.task));
  const changed = new Set(members);
  const retargeted = board.index.cards
    .filter(task => !removed.has(task.id))
    .map(task => {
      if (task.dependsOn.some(row => board.index.isLocal(row.task) && removed.has(row.task.id))) changed.add(task.id);
      return retarget(task, invalidations, board);
    });
  let after = copyBoard(
    board,
    retargeted.map(row => row.task),
  );
  const convergenceRefused = retargeted.flatMap(row => row.refused);
  if (convergenceRefused.length > 0) return { ...result, refused: convergenceRefused };
  const refused = joinCycles(after, changed);
  if (refused.length > 0) return { ...result, refused };
  const queued = joinQueue(after, before, input.now);
  if (queued.refused.length > 0) return { ...result, refused: queued.refused };
  after = queued.board;
  const priorWaits = joinWaits(before);
  // The waits across the intent boundary, both ways. A stored edge is new only when the copy without the intent lacked it; a recorded
  // hold is no edge, so every live one that names a member is listed. A remote target is never a member: only its holder can be.
  const waits = [...joinWaits(after)].flatMap(([key, wait]) => {
    const involved = members.has(wait.task) || (wait.machineId === undefined && members.has(wait.on));
    // A wait ON a member was never in the copy without the intent: there its target is missing, which is no wait of the old board.
    const was = priorWaits.has(key) && !(wait.machineId === undefined && members.has(wait.on));
    if (!involved || (wait.kind === 'dependency' && was)) return [];
    const reason =
      wait.kind === 'hold'
        ? ('hold' as const)
        : wait.machineId === undefined && queued.files.has(`${wait.task}:${wait.on}`)
          ? ('file' as const)
          : ('dependency' as const);
    return [
      {
        task: wait.task,
        on: wait.on,
        reason,
        ...(wait.machineId === undefined ? {} : { machineId: wait.machineId }),
        ...(wait.dangling ? { dangling: true as const } : {}),
      },
    ];
  });
  const [was, next] = await Promise.all([trains(before, input.now), trains(after, input.now)]);
  const unreadable = [...new Set([...was.unreadable, ...next.unreadable])];
  if (unreadable.length > 0) return { ...result, refused: unreadable.map(task => ({ task, reason: 'unreadable' })) };
  // Prospective W2 grouping only. A blocked approved spec is never advanced in the real/counterfactual board handed to W3.
  const planned = after.index.cards
    .filter(task => members.has(task.id) || board.unitIds.has(task.id))
    .map(task => (placement.has(task.id) ? { ...task, work: placement.get(task.id)! } : task));
  return {
    ...result,
    units: deriveUnits(unitTasksOf(planned)).filter(unit => unit.tasks.some(task => members.has(task))),
    invalidations,
    waits,
    clashes: queued.clashes.filter(clash => members.has(clash.task) || members.has(clash.on)),
    trains: trainMoves(was, next),
    approval: invalidations.some(item => item.running) ? 'owner' : 'lead',
  };
}
