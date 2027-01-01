/**
 * A task's read-time view (`board-design.md` §2.4, "derived at read time, never stored"): the stored task
 * plus what follows from the other tasks, session liveness and the agenda.
 *
 * - `blockedBy`, `blocks`, `rollup` and `shippedIn` are computed here, from the tasks.
 * - `lastTouchedAt`, `touchedBy` and `activity` come from the {@link ActivityDeriver} port.
 * - `openAsks` comes from the {@link TaskAskLinkSource} port (U7).
 * - `askedBy` is the one the task was stored with, else (a task from before it was stored) read from its ask's source (`origin.ts`).
 * - `origin` and `humanParent` come from the task and its ancestors (`origin.ts`), with the lineage of the
 *   sessions a task was recorded from read through the {@link FerretParents} port.
 */
import type { StandsWhy, Task, TaskId, TaskView, LaneCategory, Rollup } from '../../../contract/index.ts';
import { type BoardIndex, blockedBy, danglingBy, taskCategory, shippedIn } from './graph.ts';
import { askFerretOf, taskAskedBy, taskOrigin, humanParentOf, type OriginFacts } from './origin.ts';
import type {
  ActivityDeriver,
  BoardClock,
  TaskAskLinkSource,
  TaskActivityFacts,
  TaskAsks,
  FerretParents,
} from './ports.ts';
import { isOpenOnBoard } from './query.ts';
import { taskVisibility } from './visibility.ts';
import { type ReviewWords, reviewWordsOf } from '../work/review-words.ts';
import type { ReviewMarks } from '../work/review-marks.ts';
import { wentBackOf } from '../work/step-back.ts';
import { workViewFacts } from '../work/view-facts.ts';

export interface DerivationInputs {
  readonly index: BoardIndex;
  readonly activity: ReadonlyMap<TaskId, TaskActivityFacts>;
  readonly asks: ReadonlyMap<TaskId, TaskAsks>;
  /** The instant the views are read at (the injected clock). */
  readonly now: string;
  /** Which sessions a ferret started; absent, every session reads as the owner's. */
  readonly origins?: OriginFacts;
  /** The built tasks nobody else looked at (`review-words.ts`); absent: the review marks were not asked. */
  readonly review?: ReadonlyMap<TaskId, ReviewWords>;
  /** Which tasks have a round run now: at work they stand under Doing and count as held. Absent: none is known. */
  readonly rounds?: { has(id: TaskId): boolean; settling?(): boolean };
}

/** A task the deriver said nothing about has had no activity anyone measured. */
export const UNOBSERVED: TaskActivityFacts = { lastTouchedAt: null, touchedBy: null, activity: 'idle' };
const NO_ASKS: TaskAsks = { open: [] };
const OWNER_STARTED: OriginFacts = { startedByFerret: () => false };

const later = (left: string | null, right: string | null): string | null =>
  left === null ? right : right === null || left >= right ? left : right;

/** The live (not dropped) children of a task. */
const liveChildren = (task: Task, index: BoardIndex): readonly Task[] =>
  index.children(task.id).filter(child => child.dropped === null);

/** The latest touch over every descendant, however deep; a loop in `parent` is walked once. */
const descendantsTouchedAt = (task: Task, inputs: DerivationInputs): string | null => {
  const seen = new Set<TaskId>([task.id]);
  let latest: string | null = null;
  const queue = [...liveChildren(task, inputs.index)];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next.id)) continue;
    seen.add(next.id);
    latest = later(latest, (inputs.activity.get(next.id) ?? UNOBSERVED).lastTouchedAt);
    queue.push(...liveChildren(next, inputs.index));
  }
  return latest;
};

/** A parent's children, summed.*/
export const rollupOf = (task: Task, inputs: DerivationInputs): Rollup => {
  const byCategory: Record<LaneCategory, number> = {
    backlog: 0,
    active: 0,
    shipped: 0,
    verify: 0,
    closed: 0,
  };
  let children = 0;
  let active = 0;
  for (const child of liveChildren(task, inputs.index)) {
    const category = taskCategory(child, inputs.rounds?.has(child.id) === true);
    children += 1;
    byCategory[category] += 1;
    if ((inputs.activity.get(child.id) ?? UNOBSERVED).activity === 'active') active += 1;
  }
  return { children, byCategory, active, lastTouchedAt: descendantsTouchedAt(task, inputs) };
};

/** One task's whole view. */
export const deriveView = (task: Task, inputs: DerivationInputs): TaskView => {
  const activity = inputs.activity.get(task.id) ?? UNOBSERVED;
  const asks = inputs.asks.get(task.id) ?? NO_ASKS;
  const origins = inputs.origins ?? OWNER_STARTED;
  const blocked = [...blockedBy(task, inputs.index)];
  return {
    ...task,
    lastTouchedAt: activity.lastTouchedAt,
    touchedBy: activity.touchedBy,
    activity: activity.activity,
    rollup: rollupOf(task, inputs),
    openAsks: [...asks.open],
    blockedBy: blocked,
    blocks: inputs.index
      .dependents(task.id)
      .filter(dependent => dependent.dropped === null)
      .map(dependent => ({ id: dependent.id })),
    shippedIn: shippedIn(task),
    origin: taskOrigin(task, origins),
    askedBy: task.askedBy ?? taskAskedBy(task),
    visibility: taskVisibility(task),
    humanParent: humanParentOf(task, inputs.index, ancestor => taskOrigin(ancestor, origins)),
    ...(activity.loopNow === undefined ? {} : { loopNow: activity.loopNow }),
    ...wentBackOf(task),
    ...workViewFacts(task, {
      index: inputs.index,
      blockedBy: blocked,
      dangling: danglingBy(task, inputs.index).length > 0,
      openAsks: [...asks.open],
      ...(asks.ownerWaits === undefined ? {} : { ownerWaits: asks.ownerWaits }),
      review: inputs.review?.get(task.id),
      onRounds: inputs.rounds?.has(task.id) === true,
    }),
  };
};

/**
 * What one task's view reads ({@link deriveView}): the task, every live descendant (its roll-up and the
 * activity rolled up into it) and every ancestor on this machine (its human parent). A loop in `parent`
 * is walked once. Deriving these alone gives that task exactly the view a whole-board read gives it.
 */
export const neighbourhoodOf = (task: Task, index: BoardIndex): readonly Task[] => {
  const seen = new Map<TaskId, Task>([[task.id, task]]);
  const queue = [...liveChildren(task, index)];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next.id)) continue;
    seen.set(next.id, next);
    queue.push(...liveChildren(next, index));
  }
  let parent = task.parent === null ? undefined : index.get(task.parent);
  while (parent !== undefined && !seen.has(parent.id)) {
    seen.set(parent.id, parent);
    parent = parent.parent === null ? undefined : index.get(parent.parent);
  }
  return [...seen.values()];
};

/**
 * Asks the two ports about a set of tasks at once, so a page costs one call to each. The agenda
 * answers first: an open task ask on its agenda keeps a task from going stale. Asks is read once for the set,
 * so a neighbourhood costs the same one read as the whole board.
 */
export const gatherDerivation = async (
  tasks: readonly Task[],
  index: BoardIndex,
  ports: {
    readonly activity: ActivityDeriver;
    readonly asks: TaskAskLinkSource;
    readonly parents?: FerretParents;
    /** Which rounds passed a task: absent, the views say nothing of review. */
    readonly reviews?: Pick<ReviewMarks, 'standing' | 'snapshot'>;
    /** Which tasks have a round run now (`round-runs.ts`). */
    readonly rounds?: { has(id: TaskId): boolean; settling?(): boolean };
    readonly clock: BoardClock;
  },
  signal?: AbortSignal,
): Promise<DerivationInputs> => {
  const asks = await ports.asks.asksFor(tasks, signal);
  const activity = await ports.activity.derive({
    cards: tasks,
    index,
    asks,
    ...(ports.rounds === undefined ? {} : { rounds: ports.rounds }),
  });
  const now = ports.clock.now();
  const review = ports.reviews === undefined ? undefined : await reviewWordsOf(tasks, ports.reviews);
  const base = {
    index,
    activity,
    asks,
    now,
    ...(review === undefined ? {} : { review }),
    ...(ports.rounds === undefined ? {} : { rounds: ports.rounds }),
  };
  if (ports.parents === undefined) return base;
  return { ...base, origins: await originFacts(tasks, ports.parents) };
};

/**
 * Which of the sessions the tasks were recorded from a ferret started, asked once per session. A session
 * whose lineage cannot be read reads as the owner's, so a task is never hidden on a failed read.
 */
const originFacts = async (tasks: readonly Task[], parents: FerretParents): Promise<OriginFacts> => {
  const sessions = [...new Set(tasks.flatMap(task => askFerretOf(task) ?? []))];
  const parented = await Promise.all(
    sessions.map(async session =>
      (await parents.parentOf(session).catch(() => undefined)) === undefined ? [] : [session],
    ),
  );
  const started = new Set(parented.flat());
  return { startedByFerret: session => started.has(session) };
};

/** Whose views a sweep derives: every open task, or every task one ferret owns or holds. */
export type SweepScope = 'open' | { readonly ferret: string };

/**
 * The views a sweep reads: the open tasks (the default) or one ferret's tasks, open or closed. A closed task's view
 * is derived only when asked for by name or because a task shown waits on it (its blockers), so the 60 s sweep costs
 * the open board, not every task the machine ever had. The index covers every task: parents, children and
 * dependencies are looked up in it, never derived. Beside them, why each task stands (`why-stands.ts`), which is on no view.
 */
export const sweepViews = async (
  cards: readonly Task[],
  index: BoardIndex,
  scope: SweepScope,
  ports: Parameters<typeof gatherDerivation>[2],
  signal?: AbortSignal,
): Promise<{ readonly views: readonly TaskView[]; readonly stands: ReadonlyMap<TaskId, StandsWhy> }> => {
  const asked =
    scope === 'open'
      ? cards.filter(task => isOpenOnBoard(taskCategory(task), task.dropped !== null))
      : cards.filter(task => task.owner === scope.ferret || task.assignee === scope.ferret);
  const shown = new Map<TaskId, Task>(asked.map(task => [task.id, task]));
  for (const task of asked) {
    for (const dependency of task.dependsOn) {
      const blocker = index.get(dependency.task);
      if (blocker !== undefined) shown.set(blocker.id, blocker);
    }
  }
  const around = new Map<TaskId, Task>();
  for (const task of shown.values()) for (const near of neighbourhoodOf(task, index)) around.set(near.id, near);
  const derivation = await gatherDerivation([...around.values()], index, ports, signal);
  const stands = new Map<TaskId, StandsWhy>();
  for (const [id, facts] of derivation.activity) if (facts.stands !== undefined) stands.set(id, facts.stands);
  return { views: [...shown.values()].map(task => deriveView(task, derivation)), stands };
};
