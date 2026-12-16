/**
 * Putting and freeing blocks (Work wiring E4): the rules `fy task block` / `unblock` / `depend` call. Pure over a task and
 * the instant: each function returns what to write (the new lists and the history event) or throws the refusal, and
 * `task-actions.ts` applies it, so nothing here reads a clock or a store.
 *
 * Two homes, one meaning (`contract/work-blocks.ts`): a block on a task is a `dependsOn` entry; a block on the world is an entry
 * of `worldBlocks`; the old external wait (`blocked`) reads as a `someone-else` block. A FREED block leaves the active list and
 * lives on in the task's history (the `unblocked` event names its kind and target), so completed waits never use up the
 * room the active list is bounded to. Entries an older build marked `freedAt` are history already and are dropped at the next write.
 *
 * One block per (task, target): a second kind on the same target is refused, never swapped in silently.
 *
 * Cycles: a block on a task is refused when it would close a loop of OPEN blocks (B's `wouldCycle`, shown as
 * `&F1 -> &F2 -> &F1`); only an edge a person freed is history, one a derived event freed still counts. Known limit (B4): a loop through a `spec-after` block is refused although it need not deadlock (the
 * spec could be approved before the build the other task waits for); the refusal stands, and the way out is to say what is
 * waited for with another kind or `--freed-by`.
 */
import {
  BY_HAND_EVENT,
  type BoardDependency,
  type NonCardBlock,
  type Task,
  type TaskRef,
  formatTaskRef,
  isNonCardOpen,
  isStoredUntil,
  kindOfUntil,
  openNonCardBlocks,
  EXTERNAL_WAIT_KIND,
  MAX_NON_CARD_BLOCKS,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardIndex } from '../board/graph.ts';
import { InstantSchema } from '@ferretry/std';
import { defaultFreedBy } from './blocks.ts';
import { freedEventOf } from './open.ts';
import { wouldCycle } from './graph.ts';
import type { SchedulerCard } from './types.ts';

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
  /** The old external wait was the one freed: write `blocked: null` with the list. */
  readonly clearsExternal: boolean;
  readonly event: Event;
}
export type BlockedEvent = { readonly type: 'blocked'; readonly kind: string; readonly reason: string };
export type UnblockedEvent = {
  readonly type: 'unblocked';
  readonly kind: string;
  readonly reason: string | null;
  readonly on?: TaskRef;
};

/** The blocks still active in the list: an entry an older build marked freed is history, not carried forward. */
const activeBlocks = (task: Task): readonly NonCardBlock[] => (task.worldBlocks ?? []).filter(isNonCardOpen);

const ref = (task: Task): string => formatTaskRef(task);

/**
 * A new block on the world. One OPEN block per kind: a second would make `unblock --kind` ambiguous. The active list is
 * bounded on its own (freed blocks are not in it), and `shipped` / `released` are the older spellings of two kinds of
 * waiting on a TASK, so they are not kinds of the world.
 */
export const putWorldBlock = (task: Task, input: WorldBlockInput, now: string): WorldBlockWrite<BlockedEvent> => {
  if (isStoredUntil(input.kind))
    throw new BoardError(
      'invalid',
      `${input.kind} is the older spelling of ${kindOfUntil(input.kind)}, which waits on a task: name it with --on`,
    );
  const open = openNonCardBlocks(task);
  if (open.some(block => block.kind === input.kind))
    throw new BoardError(
      'invalid',
      `${ref(task)} already has an open ${input.kind} block: free it before you add another`,
    );
  if (activeBlocks(task).length >= MAX_NON_CARD_BLOCKS)
    throw new BoardError(
      'invalid',
      `${ref(task)} already has ${String(MAX_NON_CARD_BLOCKS)} open blocks: free one first`,
    );
  if (input.nudgeAt !== undefined && Date.parse(input.nudgeAt) <= Date.parse(now))
    throw new BoardError('invalid', `the nudge date ${input.nudgeAt} is not in the future`);
  const block: NonCardBlock = {
    kind: input.kind,
    on: null,
    freedBy: input.freedBy ?? defaultFreedBy(input.kind) ?? BY_HAND_EVENT,
    since: now,
    note: input.note,
    ...(input.nudgeAt === undefined ? {} : { nudgeAt: input.nudgeAt }),
  };
  return {
    worldBlocks: [...activeBlocks(task), block],
    clearsExternal: false,
    event: { type: 'blocked', kind: input.kind, reason: input.note },
  };
};

/**
 * Frees the open block of this kind on the world: it leaves the active list and the history keeps the event. The old
 * external wait is freed as `someone-else` (it is cleared, nothing else of the stored task is rewritten).
 */
export const freeWorldBlock = (
  task: Task,
  kind: string,
  reason: string | undefined,
): WorldBlockWrite<UnblockedEvent> => {
  const target = activeBlocks(task).find(block => block.kind === kind);
  const external = target === undefined && kind === EXTERNAL_WAIT_KIND && task.blocked !== null;
  if (target === undefined && !external) throw new BoardError('invalid', `${ref(task)} has no open ${kind} block`);
  return {
    worldBlocks: activeBlocks(task).filter(block => block !== target),
    clearsExternal: external,
    event: { type: 'unblocked', kind, reason: reason ?? null },
  };
};

const sameTask = (left: TaskRef, right: TaskRef, machineId: string): boolean =>
  left.id === right.id && (left.machineId ?? machineId) === (right.machineId ?? machineId);

/**
 * Frees the block of this kind on `on`: the dependency leaves the list and the history keeps the event. The WHOLE reference is
 * matched (a task of another machine is not the local task with the same id), and the older spelling of a kind (`shipped`)
 * names the kind it stands for.
 */
export const freeDependency = (
  task: Task,
  kind: string,
  on: TaskRef,
  machineId: string,
): readonly BoardDependency[] => {
  const target = task.dependsOn.find(
    dependency =>
      sameTask(dependency.task, on, machineId) &&
      kindOfUntil(dependency.until) === kindOfUntil(kind) &&
      dependency.freedAt === undefined,
  );
  if (target === undefined)
    throw new BoardError('invalid', `${ref(task)} has no open ${kind} block on ${formatTaskRef(on)}`);
  return task.dependsOn.filter(dependency => dependency !== target);
};

/**
 * The tasks as the scheduler's graph rules read them: only `id` and the blocks matter to `wouldCycle`, so every other field
 * is a placeholder here. An edge is history ONLY when a person or the owner freed it (`freedAt`, `override`): one a derived event
 * freed (built, done, a release) still counts, because that event can un-happen (a task moved back out of Merged) and the loop
 * would then wait forever. A dangling one counts too: it still holds. The
 * scheduler's own mapper (E5) fills every field and shares this block mapping.
 */
const blockGraph = (index: BoardIndex): readonly SchedulerCard[] =>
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
        freedBy: freedEventOf(dependency.until, dependency.freedBy),
        open: dependency.freedAt === undefined && dependency.override === undefined,
      })),
  }));

/** The loop a block of `from` on `to` would close, as `&F1 -> &F2 -> &F1`, or `null` when the graph stays acyclic. */
export const blockCycle = (index: BoardIndex, from: Task['id'], to: TaskRef): string | null => {
  if (!index.isLocal(to)) return null;
  const path = wouldCycle(blockGraph(index), { card: from, on: to.id });
  return path === null ? null : path.map(id => formatTaskRef({ id })).join(' -> ');
};
