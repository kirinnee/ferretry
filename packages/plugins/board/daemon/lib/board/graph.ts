/**
 * The board's relationships, read off the tasks: parents, dependencies and what each blocker still
 * blocks (`board-design.md` §2.7). Everything here is derived from the stored tasks on every read and
 * never stored, so there is no inverse index to drift.
 */
import {
  type BoardProjectId,
  type Task,
  type TaskId,
  categoryOf,
  formatTaskRef,
  isBlockerDone,
  type LaneCategory,
  type LaneSet,
  laneOf,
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
  isStoredUntil,
  type BoardDependency,
  workLaneCategory,
  workLaneOfTask,
} from '../../../contract/index.ts';

import { blockStatus, freedEventOf, type BlockStatus, type TargetEvents, type TargetFacts } from '../work/open.ts';

export type LaneSets = ReadonlyMap<BoardProjectId, LaneSet>;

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

/** The category of the lane a task sits in, or `undefined` when its board has no lanes this build knows. */
export const taskCategory = (task: Task, laneSets: LaneSets): LaneCategory | undefined => {
  // A Work task stands in a Work lane (derived from its stage), whatever lanes its project has.
  const work = workLaneOfTask(task);
  if (work !== undefined) return workLaneCategory(work);
  const laneSet = laneSets.get(task.projectId);
  if (laneSet === undefined) return undefined;
  const category = categoryOf(laneSet, task.laneId);
  return category.ok ? category.value : undefined;
};

/**
 * The category a write stores with a task. A Work task's comes from its STAGE alone (`taskCategory` derives it before it looks at a
 * lane set), so no lane file is read for one: a damaged lane file of its project must not stop a write to it, a deadline fail
 * above all. The lane set of the project is looked up only for a task with no `work` block, whose lane decides its category.
 */
export const storedCategory = async (
  task: Task,
  laneSetOf: (project: BoardProjectId) => Promise<LaneSet | null>,
): Promise<LaneCategory | undefined> => {
  if (task.work !== undefined) return taskCategory(task, new Map());
  const laneSet = await laneSetOf(task.projectId);
  return laneSet === null ? undefined : taskCategory(task, new Map([[task.projectId, laneSet]]));
};

/** The earliest release any of the task's merged PRs shipped in. */
export const shippedIn = (task: Task): ReleasedIn | null => {
  let earliest: ReleasedIn | null = null;
  for (const pr of task.links.prs) {
    if (pr.releasedIn !== null && (earliest === null || pr.releasedIn.at < earliest.at)) earliest = pr.releasedIn;
  }
  return earliest;
};

/**
 * Whether a task is in a release: a PR shipped in one, or (a task with no `work` block) its lane is the one a release moves
 * it into. A Work task is released by a linked release ONLY: its project's legacy lanes never decide it, so a lane that
 * happens to share its id with a release lane frees nothing.
 */
const isReleased = (task: Task, laneSets: LaneSets): boolean => {
  if (shippedIn(task) !== null) return true;
  if (task.work !== undefined) return false;
  const laneSet = laneSets.get(task.projectId);
  if (laneSet === undefined) return false;
  const lane = laneOf(laneSet, task.laneId);
  return lane.ok && lane.value.enterOn?.includes('release.published') === true;
};

/** The PR states a task has linked: a `merged` one is the task's change landing. */
const hasMergedPr = (task: Task): boolean => task.links.prs.some(pr => pr.state === 'merged');

/**
 * What has happened to a task that others may wait for, one flag per event the board can see (`CARD_BLOCK_EVENTS`). ONE
 * answer for every reader (the dependency walk, the clash queue, the merge gate, the sweep's nudge):
 *
 * - a Work task answers from its Work facts, one event at a time and never one for another: `built` is a recorded build of a
 *   make task (its `builtAt` milestone, or a stage past it: built, proven, done), `proven` a recorded proof, `released` a LINKED release, `done` its done stage (a completed act or find-out is
 *   done, not built); its display lane never decides, and a task that ended unbuilt never frees anything;
 * - any other task answers from the category of the lane it sits in, as before (it has no spec: it counts as approved once it
 *   has left the backlog);
 * - a task on a board with no lanes this build knows has had nothing happen to it.
 *
 * `released` is the caller's answer to "is it in a release", when it already has one.
 */
export const targetEvents = (
  blocker: Task,
  laneSets: LaneSets,
  released: boolean = isReleased(blocker, laneSets),
): TargetEvents => {
  const merged = hasMergedPr(blocker);
  const work = blocker.work;
  if (work !== undefined) {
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
  }
  const category = taskCategory(blocker, laneSets);
  if (category === undefined)
    return { approved: false, built: false, proven: false, done: false, released: false, merged };
  return {
    approved: category !== 'backlog',
    built: isBlockerDone(category, 'shipped', released),
    proven: category === 'verify' || category === 'closed',
    done: category === 'closed',
    released: isBlockerDone(category, 'released', released),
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
  laneSets: LaneSets,
  released: boolean,
): TargetEvents => {
  const events = targetEvents(blocker, laneSets, released);
  if (blocker.work === undefined || freedBy !== undefined || !isStoredUntil(until)) return events;
  const older = workBlockerDone(blocker, until as StoredUntil, released) === true;
  return until === 'shipped' ? { ...events, built: older } : { ...events, released: older };
};

/** The task as a block reads it: whether it ended without finishing (dropped, superseded, failed) and what happened to it. */
const targetFactsOf = (
  blocker: Task,
  until: DependencyUntil,
  freedBy: string | undefined,
  laneSets: LaneSets,
): TargetFacts => ({
  ended: blocker.dropped !== null || endedUnbuilt(blocker),
  settled: blocker.work?.stage === 'done',
  happened: happenedFor(blocker, until, freedBy, laneSets, isReleased(blocker, laneSets)),
});

/**
 * Whether a blocker no longer holds back what waits on it: the event that frees the dependency (`until`, or the `freedBy` it
 * names) has happened to it (`targetEvents`). A kind whose event the board cannot see is freed by a person, never by this.
 */
export const blockerDone = (
  blocker: Task,
  until: DependencyUntil,
  laneSets: LaneSets,
  released: boolean = isReleased(blocker, laneSets),
  freedBy?: string,
): boolean => {
  const event = freedEventOf(until, freedBy);
  return isCardBlockEvent(event) && happenedFor(blocker, until, freedBy, laneSets, released)[event];
};

/** Where a dependency stands: `freed` (overridden, freed by a person, or its event happened), `open`, or `dangling`. */
export const dependencyStatus = (dependency: BoardDependency, index: BoardIndex, laneSets: LaneSets): BlockStatus => {
  if (dependency.override !== undefined) return 'freed';
  const blocker = index.get(dependency.task);
  const target =
    blocker === undefined ? undefined : targetFactsOf(blocker, dependency.until, dependency.freedBy, laneSets);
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
export const blockedBy = (task: Task, index: BoardIndex, laneSets: LaneSets): readonly TaskRef[] =>
  task.dependsOn.filter(dependency => dependencyStatus(dependency, index, laneSets) !== 'freed').map(each => each.task);

/** The dependencies that can never be freed: their blocker is missing, dropped, superseded or failed. Never silently open. */
export const danglingBy = (task: Task, index: BoardIndex, laneSets: LaneSets): readonly TaskRef[] =>
  task.dependsOn
    .filter(dependency => dependencyStatus(dependency, index, laneSets) === 'dangling')
    .map(each => each.task);

/** How many of a task's live sub-cards are still being built: in a backlog, active or review lane. */
export const stillBuilding = (task: Task, index: BoardIndex, laneSets: LaneSets): number =>
  index.children(task.id).filter(child => {
    if (child.dropped !== null) return false;
    const category = taskCategory(child, laneSets);
    return category === 'backlog' || category === 'active' || category === 'review';
  }).length;

/**
 * The cycle adding `from → to` would close, as the refs in order (`&F1 → &F2 → &F1`), or `null` when the
 * graph stays acyclic. Walks the WHOLE graph from `to`, so a cycle two hops away is found too.
 */
export const dependencyCycle = (index: BoardIndex, from: TaskId, to: TaskRef): string | null => {
  const visited = new Set<TaskId>();
  const walk = (ref: TaskRef, path: readonly TaskRef[]): readonly TaskRef[] | null => {
    if (!index.isLocal(ref)) return null;
    if (ref.id === from) return path;
    if (visited.has(ref.id)) return null;
    visited.add(ref.id);
    for (const dependency of index.get(ref)?.dependsOn ?? []) {
      const found = walk(dependency.task, [...path, dependency.task]);
      if (found !== null) return found;
    }
    return null;
  };
  const cycle = walk(to, [{ id: from }, to]);
  return cycle === null ? null : cycle.map(formatTaskRef).join(' → ');
};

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
