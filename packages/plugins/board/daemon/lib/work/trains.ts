/**
 * MERGE TRAINS (Work wiring W3): which ready merge groups merge together in one run of CI. Pure: the caller hands over the groups
 * and what each waits for, read from the board's own rules (see `trains-read.ts`).
 *
 * A MERGE GROUP is what merges together: the tasks of one merge-gate unit, joined with any group that shares a task, so a pull
 * request is in exactly one group and never on two trains. A train is derived, never stored. The rules, in the order they decide:
 * - ONLY READY GROUPS ride: every task that links an open PR is ready to merge, no task waits on something merging cannot free, and
 *   the group is not too big for one train. A group that waits for a held group is held too ("behind"). A held group says why.
 * - A WAIT is strictly ORDERED: a group rides a LATER train than every group it waits for. The caller only draws that edge when the
 *   other group's merge supplies the event that frees the wait; any other wait is an open wait and holds the group. A STACKED group
 *   (E23's `stack-after`) rides WITH its base or after it, and inside one train the base merges first.
 * - NO TWO GROUPS THAT CLASH ride one train: they claim overlapping files of one project (`claimsClash`, the clash queue's own
 *   rule), so the later one goes to the next train that has no clash.
 * - A SIZE CAP in pull requests: a group is never split, so one larger than the cap is held ("oversize"), never let through.
 *
 * Placement is the EARLIEST train that satisfies all of it, taking the groups in dependency order (ties by group id), so two
 * reads of one board answer the same, and every group that is not on the first train says what stopped it from each train before.
 * Every function is total and deterministic.
 */
import { claimsClash, normaliseClaim } from '../board/clash-queue.ts';
import type { BoardProjectId, TaskId } from '../../../contract/index.ts';
import {
  type WorkMergeId,
  type WorkTrain,
  type WorkTrainGroup,
  type WorkTrainHeldGroup,
  type WorkTrainPassed,
  workTrainIdOf,
} from '../../../contract/work-trains.ts';

/** One wait of a group on another group; `stack` means "rides with or after" (a stacked task), otherwise "rides after". */
export interface GroupWait {
  readonly on: WorkMergeId;
  readonly stack: boolean;
}

/** What the rule reads of a merge group. */
export interface TrainGroup {
  readonly id: WorkMergeId;
  /** The project of its first task: only groups of one project clash. */
  readonly project: BoardProjectId;
  /** The tasks in the order they merge. */
  readonly tasks: readonly TaskId[];
  /** The pull requests it merges (a group of a task that links none has none). */
  readonly prs: readonly string[];
  /** The files the tasks claim. */
  readonly files: readonly string[];
  /** The tasks of the group that are not ready to merge yet. */
  readonly building: readonly TaskId[];
  /** Waits that merging cannot free, or on a task that rides no group: `task` of this group waits on `on`. */
  readonly openWaits: readonly { readonly task: TaskId; readonly on: TaskId }[];
  /** The most pull requests any work unit (one agent, one branch) holding a task of this group carries: a unit larger than the cap is held whole. */
  readonly unitPrs?: number;
  /** Waits on other groups whose merge frees them. */
  readonly waits: readonly GroupWait[];
}

export interface TrainsPlan {
  readonly trains: readonly WorkTrain[];
  readonly held: readonly WorkTrainHeldGroup[];
}

/** `merge-F12` before `merge-F100`: by the number of the first task, then the kind letter. */
const compareGroups = (a: WorkMergeId, b: WorkMergeId): number => {
  const byNumber = Number(a.slice(7)) - Number(b.slice(7));
  if (byNumber !== 0) return byNumber;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** The first path of `left` that clashes with a path of `right`, in the spelling `left` claimed it; `undefined` when none do. */
const clashingPath = (left: readonly string[], right: readonly string[]): string | undefined =>
  left.find(path => right.some(other => claimsClash(path, other)));

/** The tasks of these groups, in group order. */
const tasksOf = (groups: readonly TrainGroup[]): TaskId[] => groups.flatMap(group => group.tasks);

/** The groups not placed yet whose every wait is placed, in group order. */
const readyOf = (groups: readonly TrainGroup[], placed: ReadonlySet<WorkMergeId>): readonly TrainGroup[] =>
  groups.filter(group => !placed.has(group.id) && group.waits.every(wait => placed.has(wait.on)));

/** The pull requests a group carries, at least one (a group of a task with no PR still takes a place). */
const sizeOf = (group: TrainGroup): number => Math.max(1, group.prs.length);

type HeldWhy = WorkTrainHeldGroup['why'];

/** Why a group is held by what is its own: too big, not ready, or an open wait. `undefined` when it is ready. */
const ownHold = (group: TrainGroup, cap: number): HeldWhy | undefined => {
  const size = Math.max(sizeOf(group), group.unitPrs ?? 0);
  if (size > cap) return { kind: 'oversize', size, cap };
  if (group.building.length > 0) return { kind: 'building', tasks: [...group.building] };
  const wait = group.openWaits[0];
  return wait === undefined ? undefined : { kind: 'open-wait', task: wait.task, on: wait.on };
};

/** The groups on a circle among these (each reaches itself through the waits), and the circle each one is on. */
function circlesAmong(groups: readonly TrainGroup[]): ReadonlyMap<WorkMergeId, readonly TrainGroup[]> {
  const byId = new Map(groups.map(group => [group.id, group] as const));
  /** Every group reachable from this one by one or more waits. */
  const reach = (from: TrainGroup): ReadonlySet<WorkMergeId> => {
    const seen = new Set<WorkMergeId>();
    const todo = [...from.waits];
    for (let wait = todo.pop(); wait !== undefined; wait = todo.pop()) {
      const next = byId.get(wait.on);
      if (next === undefined || seen.has(next.id)) continue;
      seen.add(next.id);
      todo.push(...next.waits);
    }
    return seen;
  };
  const reaches = new Map(groups.map(group => [group.id, reach(group)] as const));
  const circles = new Map<WorkMergeId, readonly TrainGroup[]>();
  for (const group of groups) {
    if (reaches.get(group.id)?.has(group.id) !== true) continue;
    circles.set(
      group.id,
      groups.filter(
        other => reaches.get(group.id)?.has(other.id) === true && reaches.get(other.id)?.has(group.id) === true,
      ),
    );
  }
  return circles;
}

/**
 * The groups that can ride no train, with the reason: first those held by what is their own, then (until nothing new is held) those
 * that wait for a held group, and last the groups whose waits go in a circle ACROSS groups, which no order can place. Only the groups
 * ON a circle say `cycle` (naming its members); a group that merely waits behind one is `behind` it.
 */
function holdGroups(groups: readonly TrainGroup[], cap: number): ReadonlyMap<WorkMergeId, HeldWhy> {
  const held = new Map<WorkMergeId, HeldWhy>();
  const known = new Set(groups.map(group => group.id));
  for (const group of groups) {
    const why = ownHold(group, cap);
    if (why !== undefined) held.set(group.id, why);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const group of groups.filter(each => !held.has(each.id))) {
      const behind = group.waits.find(wait => held.has(wait.on) || !known.has(wait.on));
      if (behind === undefined) continue;
      held.set(group.id, { kind: 'behind', on: behind.on });
      changed = true;
    }
  }
  const free = groups.filter(group => !held.has(group.id));
  const placed = new Set<WorkMergeId>();
  for (let next = readyOf(free, placed); next.length > 0; next = readyOf(free, placed)) {
    for (const group of next) placed.add(group.id);
  }
  const stuck = free.filter(group => !placed.has(group.id));
  const circles = circlesAmong(stuck);
  for (const group of stuck) {
    const circle = circles.get(group.id);
    const waitedOn = group.waits.find(wait => !placed.has(wait.on));
    held.set(
      group.id,
      circle !== undefined
        ? { kind: 'cycle', tasks: tasksOf(circle) }
        : { kind: 'behind', on: (waitedOn as GroupWait).on },
    );
  }
  return held;
}

/** A train as it is being filled. */
interface Filling {
  readonly groups: { readonly group: TrainGroup; readonly passed: readonly WorkTrainPassed[] }[];
  /** Pull requests on it. */
  used: number;
}

/** What stops `group` from riding train number `at` (from 0), checked in this order: a wait, a stack, a clash, the cap. */
function obstacle(
  group: TrainGroup,
  train: Filling | undefined,
  at: number,
  trainOf: ReadonlyMap<WorkMergeId, number>,
  cap: number,
): WorkTrainPassed['because'] | undefined {
  const rides = (on: WorkMergeId): number => trainOf.get(on) ?? 0;
  const waits = group.waits.find(wait => !wait.stack && at <= rides(wait.on));
  if (waits !== undefined) return { kind: 'waits', on: waits.on };
  const stacked = group.waits.find(wait => wait.stack && at < rides(wait.on));
  if (stacked !== undefined) return { kind: 'stacked', on: stacked.on };
  if (train === undefined) return undefined;
  for (const other of train.groups) {
    const path = other.group.project === group.project ? clashingPath(group.files, other.group.files) : undefined;
    if (path !== undefined) return { kind: 'clash', with: other.group.id, path };
  }
  if (train.used + sizeOf(group) > cap) return { kind: 'full', used: train.used, cap };
  return undefined;
}

function trainOut(train: Filling, at: number): WorkTrain {
  const members: WorkTrainGroup[] = train.groups.map(({ group, passed }) => ({
    group: group.id,
    project: group.project,
    tasks: [...group.tasks],
    prs: [...group.prs],
    passed: [...passed],
  }));
  const claimed = new Set(train.groups.flatMap(({ group }) => group.files).map(file => normaliseClaim(file) || '.'));
  return {
    id: workTrainIdOf(at + 1),
    groups: members,
    tasks: tasksOf(train.groups.map(each => each.group)),
    prs: train.groups.flatMap(each => each.group.prs),
    files: [...claimed].sort(),
  };
}

/**
 * The trains and the held groups of these groups. `cap` is the most PULL REQUESTS one train carries (at least 1); a group (or work
 * unit) larger than the cap is held whole.
 */
export function composeTrains(groups: readonly TrainGroup[], cap: number): TrainsPlan {
  const ordered = [...groups].sort((a, b) => compareGroups(a.id, b.id));
  const hold = holdGroups(ordered, cap);
  const free = ordered.filter(group => !hold.has(group.id));
  const trainOf = new Map<WorkMergeId, number>();
  const trains: Filling[] = [];
  const placed = new Set<WorkMergeId>();
  for (let batch = readyOf(free, placed); batch.length > 0; batch = readyOf(free, placed)) {
    const group = batch[0];
    if (group === undefined) break;
    const passed: WorkTrainPassed[] = [];
    let at = 0;
    for (; ; at += 1) {
      const because = obstacle(group, trains[at], at, trainOf, cap);
      if (because === undefined) break;
      passed.push({ train: at + 1, because });
    }
    const train = trains[at] ?? { groups: [], used: 0 };
    trains[at] = train;
    train.groups.push({ group, passed });
    train.used += sizeOf(group);
    trainOf.set(group.id, at);
    placed.add(group.id);
  }
  return {
    trains: trains.map((train, at) => trainOut(train, at)),
    held: ordered.flatMap(group => {
      const why = hold.get(group.id);
      return why === undefined
        ? []
        : [{ group: group.id, project: group.project, tasks: [...group.tasks], prs: [...group.prs], why }];
    }),
  };
}
