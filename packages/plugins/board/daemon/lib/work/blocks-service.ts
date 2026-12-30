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
 * Cycles: a block on a task is refused when it would close a loop of OPEN blocks (B's `wouldCycleOver`, shown as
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
  factsOf,
  formatTaskRef,
  isNonCardOpen,
  isStoredUntil,
  kindOfUntil,
  openNonCardBlocks,
  UNREAD_KIND,
  unreadOf,
  EXTERNAL_WAIT_KIND,
  MAX_NON_CARD_BLOCKS,
  SNOOZED_KIND,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardIndex } from '../board/graph.ts';
import { defaultFreedBy } from './blocks.ts';
import { freedEventOf } from './open.ts';
import { blockTargets, wouldCycleOver } from './graph.ts';
import type { SchedulerBlock } from './types.ts';
import { effectiveBlocks } from './holds.ts';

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
  /** The unblock took the task out of a clash queue on purpose (a ship wait freed while the claims clash). */
  readonly waives?: true;
};

/** The blocks still active in the list: an entry an older build marked freed is history, not carried forward. */
const activeBlocks = (task: Task): readonly NonCardBlock[] => (task.worldBlocks ?? []).filter(isNonCardOpen);

const ref = (task: Task): string => formatTaskRef(task);

/** Whether the task waits on the world with a block of this kind (the old external wait reads as `someone-else`). THE uniqueness check, for the typed and the bare write alike. */
const openOfKind = (task: Task, kind: string): boolean => openNonCardBlocks(task).some(block => block.kind === kind);

/**
 * The bare `block` (the old external wait, no kind): the one `someone-else` wait of the task. When a typed one is already open
 * it is UPDATED (its words and its start), never a second entry beside it; the old `blocked` field is kept in step when an
 * older record holds both. Otherwise the old field is set, as it always was.
 */
/** Whether the task has an open external wait: the old field, or an open typed `someone-else` block. */
export const waitsOnExternal = (task: Task): boolean => openOfKind(task, EXTERNAL_WAIT_KIND);

export const putExternalWait = (
  task: Task,
  reason: string,
  now: string,
): { readonly blocked: Task['blocked']; worldBlocks?: NonCardBlock[] } => {
  const isTyped = (block: NonCardBlock): boolean => isNonCardOpen(block) && block.kind === EXTERNAL_WAIT_KIND;
  const world = task.worldBlocks ?? [];
  if (!world.some(isTyped)) return { blocked: { on: 'external', reason, since: now } };
  return {
    blocked: task.blocked === null ? null : { on: 'external', reason, since: now },
    worldBlocks: world.map(block => (isTyped(block) ? { ...block, note: reason, since: now } : block)),
  };
};

/** The one line of a task with more than one thing on it: each of them stands whole below. */
const MORE_TO_READ = 'There is more than one thing to read.';

/**
 * A new block on the world. One OPEN block per kind: a second would make `unblock --kind` ambiguous. The active list is
 * bounded on its own (freed blocks are not in it), and `shipped` / `released` are the older spellings of two kinds of
 * waiting on a TASK, so they are not kinds of the world.
 */
export const putWorldBlock = (task: Task, input: WorldBlockInput, now: string): WorldBlockWrite<BlockedEvent> => {
  // What he has not read yet is ONE entry, however many results are behind it: the words stand in the story, and it keeps its first instant so that all of them are found.
  if (input.kind === UNREAD_KIND) {
    const before = unreadOf(task);
    const unread = {
      kind: UNREAD_KIND,
      on: null,
      freedBy: BY_HAND_EVENT,
      since: before?.since ?? now,
      note: before === undefined || before.note === input.note ? input.note : MORE_TO_READ,
    } as const;
    return {
      worldBlocks: [...activeBlocks(task).filter(block => block.kind !== UNREAD_KIND), unread],
      clearsExternal: false,
      event: { type: 'blocked', kind: input.kind, reason: input.note },
    };
  }
  if (isStoredUntil(input.kind))
    throw new BoardError(
      'invalid',
      `${input.kind} is the older spelling of ${kindOfUntil(input.kind)}, which waits on a task: name it with --on`,
    );
  // Snoozed again: the new time stands in the place of the old one.
  const others = activeBlocks(task).filter(block => input.kind !== SNOOZED_KIND || block.kind !== SNOOZED_KIND);
  if (input.kind !== SNOOZED_KIND && openOfKind(task, input.kind))
    throw new BoardError(
      'invalid',
      `${ref(task)} already has an open ${input.kind} block: free it before you add another`,
    );
  if (others.length >= MAX_NON_CARD_BLOCKS)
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
    worldBlocks: [...others, block],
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
  const external = kind === EXTERNAL_WAIT_KIND && task.blocked !== null;
  // EVERY open entry of the kind is freed: an older record may already hold two (the old field and a typed one).
  const stays = activeBlocks(task).filter(block => block.kind !== kind);
  if (stays.length === activeBlocks(task).length && !external)
    throw new BoardError('invalid', `${ref(task)} has no open ${kind} block`);
  return {
    worldBlocks: stays,
    clearsExternal: external,
    event: { type: 'unblocked', kind, reason: reason ?? null },
  };
};

/**
 * Refuses a wait for an event the task can never produce: an act or a find-out is never BUILT or PROVEN (a make task is).
 * The older `shipped` / `released` spellings with no `freedBy` keep their old reading (a finished act is shipped), so they pass.
 */
export const requireEventPossible = (target: Task, until: string, freedBy: string | undefined): void => {
  const kind = target.work?.kind;
  if (kind === undefined || kind === 'make' || (freedBy === undefined && isStoredUntil(until))) return;
  const event = freedEventOf(until, freedBy);
  if (event !== 'built' && event !== 'proven') return;
  const article = kind === 'act' ? 'an act' : 'a Discovery';
  throw new BoardError('invalid', `${ref(target)} is ${article}: it will never be ${event}`);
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
  // A wait the daemon wrote when a claim landed is not this block's to free by hand: the merge gate still derives the same
  // wait from the claims, so the row would go and the wait would stay. The waiver is `undepend`, which the gate honours.
  if (factsOf(task).claimWaits.some(wait => sameTask(wait, on, machineId)))
    throw new BoardError(
      'invalid',
      `${ref(task)}'s wait on ${formatTaskRef(on)} came from a file claim, so unblock cannot free it: waive it with undepend (\`fy task undepend ${task.id} ${on.id}\`)`,
    );
  return task.dependsOn.filter(dependency => dependency !== target);
};

/** The one cycle rule, asked of a board: the loop a block of `from` on `to` would close, as `&F1 -> &F2 -> &F1`, or `null`. */
export type CycleCheck = (from: Task['id'], to: TaskRef) => string | null;

/**
 * The cycle rule over the board `index` reads, built ONCE per judgement and asked as often as needed. The graph is a LAZY view: the
 * waits of a card are read (`blocksOf`, by default `effectiveBlocks`: live rows plus recorded Work holds) the first time the
 * walk reaches it and kept for the rest of the view's life, so a question costs the cards it reaches (a walk from the target) and
 * never the whole board. An edge is history ONLY when a person or the owner freed it (`freedAt`, `override`): one a derived
 * event freed (built, done, a release) still counts, because that event can un-happen (a task moved back out of Merged) and the
 * loop would then wait forever. A dangling one counts too: it still holds. A view is only as fresh as the board it was built on:
 * build a new one after a write.
 */
export const cycleCheck = (
  index: BoardIndex,
  blocksOf: (task: Task, index: BoardIndex) => readonly SchedulerBlock[] = effectiveBlocks,
): CycleCheck => {
  const waits = new Map<string, readonly string[]>();
  const exists = (id: string): boolean => index.get({ id: id as Task['id'] }) !== undefined;
  const waitsOf = (id: string): readonly string[] => {
    const known = waits.get(id);
    if (known !== undefined) return known;
    const task = index.get({ id: id as Task['id'] });
    const targets = task === undefined ? [] : blockTargets(blocksOf(task, index), exists);
    waits.set(id, targets);
    return targets;
  };
  return (from, to) => {
    if (!index.isLocal(to)) return null;
    const path = wouldCycleOver(waitsOf, { card: from, on: to.id });
    return path === null ? null : path.map(id => formatTaskRef({ id })).join(' -> ');
  };
};

/** One question of the cycle rule on a board read once (`cycleCheck`): use `cycleCheck` itself when several are asked of the same board. */
export const blockCycle = (index: BoardIndex, from: Task['id'], to: TaskRef): string | null =>
  cycleCheck(index)(from, to);
