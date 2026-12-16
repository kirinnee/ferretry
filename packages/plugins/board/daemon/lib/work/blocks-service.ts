/**
 * Putting and freeing blocks (Work wiring E4): the rules `fy task block` / `unblock` / `depend` call. Pure over a task and
 * the instant: each function returns what to write (the new lists and the history event) or throws the refusal, and
 * `task-actions.ts` applies it, so nothing here reads a clock or a store.
 *
 * Two homes, one meaning (`contract/work-blocks.ts`): a block on a task is a `dependsOn` entry; a block on the world is an entry
 * of `worldBlocks`. A freed block is never deleted: `freedAt` records who-knows-when, and the history says why.
 *
 * Cycles: a new block on a task is refused when it would close a loop of OPEN blocks (B's `wouldCycle`, shown as
 * `&F1 -> &F2 -> &F1`). Known limit (B4): a loop through a `spec-after` block is refused although it need not deadlock (the
 * spec could be approved before the build the other task waits for); the refusal stands, and the way out is to say what is
 * waited for with another kind or `--freed-by`.
 */
import {
  type BoardDependency,
  type NonCardBlock,
  type Task,
  type TaskRef,
  formatTaskRef,
  kindOfUntil,
  openNonCardBlocks,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { type BoardIndex, type LaneSets, dependencyStatus } from '../board/graph.ts';
import { InstantSchema } from '@ferretry/std';
import { defaultFreedBy } from './blocks.ts';
import { wouldCycle } from './graph.ts';
import type { SchedulerCard } from './types.ts';

const MAX_WORLD_BLOCKS = 64;

/** A block on the world, as asked: its kind, the words that say what it waits for, and optionally the event and a nudge date. */
export interface WorldBlockInput {
  readonly kind: string;
  readonly note: string;
  readonly freedBy?: string | undefined;
  readonly nudgeAt?: string | undefined;
}

/** What a block write changes on the task: the new list and the history event that says why. */
export interface WorldBlockWrite<Event> {
  readonly worldBlocks: readonly NonCardBlock[];
  readonly event: Event;
}
export type BlockedEvent = { readonly type: 'blocked'; readonly kind: string; readonly reason: string };
export type UnblockedEvent = { readonly type: 'unblocked'; readonly kind: string; readonly reason: string | null };

const ref = (task: Task): string => formatTaskRef(task);

/** A new block on the world. One OPEN block per kind: a second would make `unblock --kind` ambiguous. */
export const putWorldBlock = (task: Task, input: WorldBlockInput, now: string): WorldBlockWrite<BlockedEvent> => {
  const open = openNonCardBlocks(task);
  if (open.some(block => block.kind === input.kind))
    throw new BoardError(
      'invalid',
      `${ref(task)} already has an open ${input.kind} block: free it before you add another`,
    );
  if ((task.worldBlocks ?? []).length >= MAX_WORLD_BLOCKS)
    throw new BoardError(
      'invalid',
      `${ref(task)} has ${String(MAX_WORLD_BLOCKS)} blocks: remove a freed one's history first`,
    );
  if (input.nudgeAt !== undefined && Date.parse(input.nudgeAt) <= Date.parse(now))
    throw new BoardError('invalid', `the nudge date ${input.nudgeAt} is not in the future`);
  const block: NonCardBlock = {
    kind: input.kind,
    on: null,
    freedBy: input.freedBy ?? defaultFreedBy(input.kind) ?? input.kind,
    since: now,
    note: input.note,
    ...(input.nudgeAt === undefined ? {} : { nudgeAt: input.nudgeAt }),
  };
  return {
    worldBlocks: [...(task.worldBlocks ?? []), block],
    event: { type: 'blocked', kind: input.kind, reason: input.note },
  };
};

/** Frees the open block of this kind on the world: `freedAt` is written, the block stays as history. */
export const freeWorldBlock = (
  task: Task,
  kind: string,
  reason: string | undefined,
  now: string,
): WorldBlockWrite<UnblockedEvent> => {
  const target = openNonCardBlocks(task).find(block => block.kind === kind);
  if (target === undefined) throw new BoardError('invalid', `${ref(task)} has no open ${kind} block`);
  return {
    worldBlocks: (task.worldBlocks ?? []).map(block => (block === target ? { ...block, freedAt: now } : block)),
    event: { type: 'unblocked', kind, reason: reason ?? null },
  };
};

/** Frees the block on `on` of this kind: the dependency keeps its place (history) with `freedAt` written. */
export const freeDependency = (task: Task, kind: string, on: TaskRef, now: string): readonly BoardDependency[] => {
  const target = task.dependsOn.find(
    dependency =>
      dependency.task.id === on.id && kindOfUntil(dependency.until) === kind && dependency.freedAt === undefined,
  );
  if (target === undefined)
    throw new BoardError('invalid', `${ref(task)} has no open ${kind} block on ${formatTaskRef(on)}`);
  return task.dependsOn.map(dependency => (dependency === target ? { ...dependency, freedAt: now } : dependency));
};

/**
 * The tasks as the scheduler's graph rules read them: only `id` and the blocks matter to `wouldCycle`, so every other field
 * is a placeholder here. An edge is open when its dependency is not freed (a dangling one is open: it still holds). The
 * scheduler's own mapper (E5) fills every field and shares this block mapping.
 */
const blockGraph = (index: BoardIndex, laneSets: LaneSets): readonly SchedulerCard[] =>
  index.cards.map(task => ({
    id: task.id,
    parent: task.parent?.id ?? null,
    project: task.projectId,
    priority: null,
    emergency: false,
    state: 'ready',
    leaf: true,
    deadline: null,
    createdAt: InstantSchema.parse(task.createdAt),
    blocks: task.dependsOn
      .filter(dependency => index.isLocal(dependency.task))
      .map(dependency => ({
        kind: kindOfUntil(dependency.until),
        on: dependency.task.id,
        freedBy: dependency.freedBy ?? kindOfUntil(dependency.until),
        open: dependencyStatus(dependency, index, laneSets) !== 'freed',
      })),
  }));

/** The loop a new block of `from` on `to` would close, as `&F1 -> &F2 -> &F1`, or `null` when the graph stays acyclic. */
export const blockCycle = (index: BoardIndex, laneSets: LaneSets, from: Task['id'], to: TaskRef): string | null => {
  if (!index.isLocal(to)) return null;
  const path = wouldCycle(blockGraph(index, laneSets), { card: from, on: to.id });
  return path === null ? null : path.map(id => formatTaskRef({ id })).join(' -> ');
};
