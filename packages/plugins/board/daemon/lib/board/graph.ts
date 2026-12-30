/**
 * The board's relationships, read off the tasks: parents, dependencies and what each blocker still
 * blocks (`board-design.md` §2.7). Everything here is derived from the stored tasks on every read and
 * never stored, so there is no inverse index to drift.
 */
import {
  type Task,
  type TaskId,
  type LaneCategory,
  type ReleasedIn,
  type StoredUntil,
  type DependencyUntil,
  type TaskRef,
  workBlockerDone,
  buildRecorded,
  provenRecorded,
  specApproved,
  endedUnbuilt,
  isCardBlockEvent,
  isUnbegun,
  isStoredUntil,
  type BoardDependency,
  workLaneCategory,
  workLaneOfTask,
  livePrs,
} from '../../../contract/index.ts';

import { blockStatus, freedEventOf, type BlockStatus, type TargetEvents, type TargetFacts } from '../work/open.ts';

/** Every task, keyed for the walks the board makes. Refs that name another machine resolve to nothing. */
export class BoardIndex {
  private readonly byId = new Map<TaskId, Task>();
  private readonly childrenById = new Map<TaskId, Task[]>();
  private readonly dependentsById = new Map<TaskId, Task[]>();

  constructor(
    readonly cards: readonly Task[],
    readonly machineId: string,
  ) {
    for (const task of cards) this.byId.set(task.id, task);
    for (const task of cards) {
      if (task.parent !== null && this.isLocal(task.parent)) push(this.childrenById, task.parent.id, task);
      for (const dependency of task.dependsOn) {
        if (this.isLocal(dependency.task)) push(this.dependentsById, dependency.task.id, task);
      }
    }
  }

  /** Whether a ref names a task on this machine. */
  isLocal(ref: TaskRef): boolean {
    return ref.machineId === undefined || ref.machineId === this.machineId;
  }

  get(ref: TaskRef): Task | undefined {
    return this.isLocal(ref) ? this.byId.get(ref.id) : undefined;
  }

  /** The tasks whose parent is this one, in store order. */
  children(id: TaskId): readonly Task[] {
    return this.childrenById.get(id) ?? [];
  }

  /** The tasks that depend on this one, in store order. */
  dependents(id: TaskId): readonly Task[] {
    return this.dependentsById.get(id) ?? [];
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The category of the lane a task stands in: its lane is derived from its stage (and, at work, from whether a round run is on it). */
export const taskCategory = (task: Task, onRounds = false): LaneCategory =>
  workLaneCategory(workLaneOfTask({ work: task.work, assignee: task.assignee, onRounds }));

/**
 * What a task counts as for whoever asks who holds it and how long it may rest: its lane's category, but a task nobody has begun
 * ({@link isUnbegun}) waits. Whoever shows, counts or filters lanes asks {@link taskCategory}.
 */
export const restCategory = (task: Task, onRounds = false): LaneCategory =>
  isUnbegun(task) ? 'backlog' : taskCategory(task, onRounds);

/** The earliest release any of the PRs of the spec that stands shipped in (an older version's release is history, not this one's). */
export const shippedIn = (task: Task): ReleasedIn | null => {
  let earliest: ReleasedIn | null = null;
  for (const pr of livePrs(task)) {
    if (pr.releasedIn !== null && (earliest === null || pr.releasedIn.at < earliest.at)) earliest = pr.releasedIn;
  }
  return earliest;
};

/** Whether a task is in a release: a PR it was linked under shipped in one. A task's lane never decides it. */
const isReleased = (task: Task): boolean => shippedIn(task) !== null;

/** The PR states a task has linked under the spec that stands: a `merged` one is the task's change landing. */
const hasMergedPr = (task: Task): boolean => livePrs(task).some(pr => pr.state === 'merged');

/**
 * What has happened to a task that others may wait for, one flag per event the board can see (`CARD_BLOCK_EVENTS`). ONE
 * answer for every reader (the dependency walk, the clash queue, the merge gate, the sweep's nudge):
 *
 * - a Work task answers from its Work facts, one event at a time and never one for another: `built` is a recorded build of a
 *   make task (its `builtAt` milestone, or a stage past it: built, proven, done), `proven` a recorded proof, `released` a LINKED release, `done` its done stage (a completed act or find-out is
 *   done, not built); its display lane never decides, and a task that ended unbuilt never frees anything;
 *
 * `released` is the caller's answer to "is it in a release", when it already has one.
 */
export const targetEvents = (blocker: Task, released: boolean = isReleased(blocker)): TargetEvents => {
  const merged = hasMergedPr(blocker);
  const work = blocker.work;
  const finished = !endedUnbuilt(blocker);
  const make = work.kind === 'make';
  const built = make && finished && buildRecorded(work);
  return {
    approved: specApproved(work),
    built,
    // Proven is a RECORDED proof only (the proven stage or the provenAt milestone): finishing, built or not, proves nothing.
    proven: finished && provenRecorded(work),
    done: finished && work.stage === 'done',
    released: finished && released && (!make || built),
    merged,
  };
};

/**
 * What happened to the task, as THIS block's spelling reads it. A dependency written before block kinds (`until: shipped` or
 * `released`, naming no event of its own) keeps the old answer for a Work task (`workBlockerDone`: a finished act or
 * find-out is shipped); a block of a kind reads the real event only.
 */
const happenedFor = (
  blocker: Task,
  until: DependencyUntil,
  freedBy: string | undefined,
  released: boolean,
): TargetEvents => {
  const events = targetEvents(blocker, released);
  if (freedBy !== undefined || !isStoredUntil(until)) return events;
  const older = workBlockerDone(blocker, until as StoredUntil, released);
  return until === 'shipped' ? { ...events, built: older } : { ...events, released: older };
};

/** The task as a block reads it: whether it ended without finishing (dropped, superseded, failed) and what happened to it. */
const targetFactsOf = (blocker: Task, until: DependencyUntil, freedBy: string | undefined): TargetFacts => ({
  ended: blocker.dropped !== null || endedUnbuilt(blocker),
  settled: blocker.work.stage === 'done',
  happened: happenedFor(blocker, until, freedBy, isReleased(blocker)),
});

/**
 * Whether a blocker no longer holds back what waits on it: the event that frees the dependency (`until`, or the `freedBy` it
 * names) has happened to it (`targetEvents`). A kind whose event the board cannot see is freed by a person, never by this.
 */
export const blockerDone = (
  blocker: Task,
  until: DependencyUntil,
  released: boolean = isReleased(blocker),
  freedBy?: string,
): boolean => {
  const event = freedEventOf(until, freedBy);
  return isCardBlockEvent(event) && happenedFor(blocker, until, freedBy, released)[event];
};

/** Where a dependency stands: `freed` (overridden, freed by a person, or its event happened), `open`, or `dangling`. */
export const dependencyStatus = (dependency: BoardDependency, index: BoardIndex): BlockStatus => {
  if (dependency.override !== undefined) return 'freed';
  const blocker = index.get(dependency.task);
  const target = blocker === undefined ? undefined : targetFactsOf(blocker, dependency.until, dependency.freedBy);
  return blockStatus(
    {
      on: dependency.task.id,
      freedBy: freedEventOf(dependency.until, dependency.freedBy),
      freedAt: dependency.freedAt,
    },
    target,
  );
};

/**
 * The dependencies still holding a task back: not overridden or freed, and the blocker's event not yet happened. A blocker
 * this machine cannot read (on another machine, quarantined, on a board with no lanes) still blocks, and so does a dropped
 * or superseded one: its work will never ship, and the dependent's ferret has to remove the dependency on purpose
 * (`danglingBy` names those).
 */
export const blockedBy = (task: Task, index: BoardIndex): readonly TaskRef[] =>
  task.dependsOn.filter(dependency => dependencyStatus(dependency, index) !== 'freed').map(each => each.task);

/** The dependencies that can never be freed: their blocker is missing, dropped, superseded or failed. Never silently open. */
export const danglingBy = (task: Task, index: BoardIndex): readonly TaskRef[] =>
  task.dependsOn.filter(dependency => dependencyStatus(dependency, index) === 'dangling').map(each => each.task);

/**
 * Whether putting `task` under `parent` would close a loop in the parent chain: `parent` is `task` itself,
 * or one of its descendants. The walk is bounded by the chain's own length and stops at a repeat.
 */
export const parentLoop = (index: BoardIndex, task: TaskId, parent: TaskRef): boolean => {
  const seen = new Set<TaskId>();
  let next: TaskRef | null = parent;
  while (next !== null && index.isLocal(next) && !seen.has(next.id)) {
    if (next.id === task) return true;
    seen.add(next.id);
    next = index.get(next)?.parent ?? null;
  }
  return false;
};

/** Whether the write that left `task` as it is put a wait on another task on it: a `depended` event, or its creation, with nothing newer. */
export const beganToWait = (task: Task): boolean => {
  const at = task.history.at(-1)?.at;
  return (
    task.dependsOn.length > 0 &&
    task.history.some(event => event.at === at && (event.type === 'depended' || event.type === 'created'))
  );
};
