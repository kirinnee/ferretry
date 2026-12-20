/**
 * MERGE TRAINS (Work wiring W3): which ready work units merge together in one run of CI. Pure: the caller hands over the units
 * and what each waits for.
 *
 * A train is derived, never stored. The rules, in the order they decide (the owner's, 20 Dec plan):
 * - ONLY READY UNITS ride: every task of the unit is ready to merge (an open, finished, green pull request), no task waits on an
 *   open task outside the units, and the unit's waits are not in a loop. A unit that waits for a held unit is held too ("behind").
 *   A held unit says why.
 * - A WAIT is strictly ORDERED: a unit rides a LATER train than every unit it waits for. A STACKED unit (E23: its task's
 *   `stack-after` row) rides WITH its base or after it, and inside one train the base merges first.
 * - NO TWO UNITS THAT CLASH ride one train: they claim overlapping files of one project (`claimsClash`, the clash queue's own
 *   rule), so the later one goes to the next train that has no clash.
 * - A SIZE CAP in tasks: a unit is never split, so one larger than the cap rides a train alone.
 *
 * Placement is the EARLIEST train that satisfies all of it, taking the units in dependency order (ties by unit id), so two
 * reads of one board answer the same, and every unit that is not on the first train says what stopped it from each train before.
 * Every function is total and deterministic.
 */
import { claimsClash, normaliseClaim } from '../board/clash-queue.ts';
import type { BoardProjectId, TaskId } from '../../../contract/index.ts';
import {
  type WorkTrain,
  type WorkTrainHeldUnit,
  type WorkTrainPassed,
  type WorkTrainUnit,
  workTrainIdOf,
} from '../../../contract/work-trains.ts';
import type { WorkUnitId } from '../../../contract/work-units.ts';

/** One wait of a unit on another unit; `stack` means "rides with or after" (a stacked task), otherwise "rides after". */
export interface UnitWait {
  readonly on: WorkUnitId;
  readonly stack: boolean;
}

/** What the rule reads of a unit. */
export interface TrainUnit {
  readonly id: WorkUnitId;
  /** The project it belongs to: units of two projects claim no file in common, so they never clash. */
  readonly project: BoardProjectId;
  /** The tasks in the order they merge. */
  readonly tasks: readonly TaskId[];
  /** The files the tasks claim. */
  readonly files: readonly string[];
  /** The tasks of the unit that are not ready to merge yet. */
  readonly building: readonly TaskId[];
  /** The tasks of the unit whose waits go in a circle (the unit's own `cycle`). */
  readonly cycle: readonly TaskId[];
  /** Waits on tasks in no unit that have not finished: `task` of this unit waits on `on`. */
  readonly openWaits: readonly { readonly task: TaskId; readonly on: TaskId }[];
  /** Waits on other units. */
  readonly waits: readonly UnitWait[];
}

export interface TrainsPlan {
  readonly trains: readonly WorkTrain[];
  readonly held: readonly WorkTrainHeldUnit[];
}

/** `unit-F12` before `unit-F100`: by the number of the first task, then the kind letter. */
const compareUnits = (a: WorkUnitId, b: WorkUnitId): number => {
  const byNumber = Number(a.slice(6)) - Number(b.slice(6));
  if (byNumber !== 0) return byNumber;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** The first path of `left` that clashes with a path of `right`, in the spelling `left` claimed it; `undefined` when none do. */
const clashingPath = (left: readonly string[], right: readonly string[]): string | undefined =>
  left.find(path => right.some(other => claimsClash(path, other)));

/** The tasks of these units, in unit order. */
const tasksOf = (units: readonly TrainUnit[]): TaskId[] => units.flatMap(unit => unit.tasks);

/** The units not placed yet whose every wait is placed, in unit order. */
const readyOf = (units: readonly TrainUnit[], placed: ReadonlySet<WorkUnitId>): readonly TrainUnit[] =>
  units.filter(unit => !placed.has(unit.id) && unit.waits.every(wait => placed.has(wait.on)));

/** Why a unit is held by what is its own: not ready, a circle inside it, or an open wait. `undefined` when it is ready. */
const ownHold = (unit: TrainUnit): WorkTrainHeldUnit['why'] | undefined => {
  if (unit.building.length > 0) return { kind: 'building', tasks: [...unit.building] };
  if (unit.cycle.length > 0) return { kind: 'cycle', tasks: [...unit.cycle] };
  const wait = unit.openWaits[0];
  return wait === undefined ? undefined : { kind: 'open-wait', task: wait.task, on: wait.on };
};

/**
 * The units that can ride no train, with the reason: first those held by what is their own, then (until nothing new is held) those
 * that wait for a held unit, and last the units whose waits go in a circle ACROSS units, which no order can place.
 */
function holdUnits(units: readonly TrainUnit[]): ReadonlyMap<WorkUnitId, WorkTrainHeldUnit['why']> {
  const held = new Map<WorkUnitId, WorkTrainHeldUnit['why']>();
  const known = new Set(units.map(unit => unit.id));
  for (const unit of units) {
    const why = ownHold(unit);
    if (why !== undefined) held.set(unit.id, why);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const unit of units.filter(each => !held.has(each.id))) {
      const behind = unit.waits.find(wait => held.has(wait.on) || !known.has(wait.on));
      if (behind === undefined) continue;
      held.set(unit.id, { kind: 'behind', on: behind.on });
      changed = true;
    }
  }
  const free = units.filter(unit => !held.has(unit.id));
  const placed = new Set<WorkUnitId>();
  for (let next = readyOf(free, placed); next.length > 0; next = readyOf(free, placed)) {
    for (const unit of next) placed.add(unit.id);
  }
  const looped = free.filter(unit => !placed.has(unit.id));
  for (const unit of looped) held.set(unit.id, { kind: 'cycle', tasks: tasksOf(looped) });
  return held;
}

/** A train as it is being filled. */
interface Filling {
  readonly units: { readonly unit: TrainUnit; readonly passed: readonly WorkTrainPassed[] }[];
  used: number;
}

/** What stops `unit` from riding train number `at` (from 0), checked in this order: a wait, a stack, a clash, the cap. */
function obstacle(
  unit: TrainUnit,
  train: Filling | undefined,
  at: number,
  trainOf: ReadonlyMap<WorkUnitId, number>,
  cap: number,
): WorkTrainPassed['because'] | undefined {
  const rides = (on: WorkUnitId): number => trainOf.get(on) ?? 0;
  const waits = unit.waits.find(wait => !wait.stack && at <= rides(wait.on));
  if (waits !== undefined) return { kind: 'waits', on: waits.on };
  const stacked = unit.waits.find(wait => wait.stack && at < rides(wait.on));
  if (stacked !== undefined) return { kind: 'stacked', on: stacked.on };
  if (train === undefined) return undefined;
  for (const other of train.units) {
    const path = other.unit.project === unit.project ? clashingPath(unit.files, other.unit.files) : undefined;
    if (path !== undefined) return { kind: 'clash', with: other.unit.id, path };
  }
  if (train.used + unit.tasks.length > cap) return { kind: 'full', used: train.used, cap };
  return undefined;
}

function trainOut(train: Filling, at: number): WorkTrain {
  const members: WorkTrainUnit[] = train.units.map(({ unit, passed }) => ({
    unit: unit.id,
    project: unit.project,
    tasks: [...unit.tasks],
    passed: [...passed],
  }));
  const claimed = new Set(train.units.flatMap(({ unit }) => unit.files).map(file => normaliseClaim(file) || '.'));
  return {
    id: workTrainIdOf(at + 1),
    units: members,
    tasks: tasksOf(train.units.map(each => each.unit)),
    files: [...claimed].sort(),
  };
}

/**
 * The trains and the held units of these units. `cap` is the most TASKS one train carries (at least 1; a unit larger than the cap
 * rides a train alone).
 */
export function composeTrains(units: readonly TrainUnit[], cap: number): TrainsPlan {
  const ordered = [...units].sort((a, b) => compareUnits(a.id, b.id));
  const hold = holdUnits(ordered);
  const free = ordered.filter(unit => !hold.has(unit.id));
  const trainOf = new Map<WorkUnitId, number>();
  const trains: Filling[] = [];
  const placed = new Set<WorkUnitId>();
  for (let batch = readyOf(free, placed); batch.length > 0; batch = readyOf(free, placed)) {
    const unit = batch[0];
    if (unit === undefined) break;
    const passed: WorkTrainPassed[] = [];
    let at = 0;
    for (; ; at += 1) {
      const because = obstacle(unit, trains[at], at, trainOf, cap);
      if (because === undefined) break;
      passed.push({ train: at + 1, because });
    }
    const train = trains[at] ?? { units: [], used: 0 };
    trains[at] = train;
    train.units.push({ unit, passed });
    train.used += unit.tasks.length;
    trainOf.set(unit.id, at);
    placed.add(unit.id);
  }
  return {
    trains: trains.map((train, at) => trainOut(train, at)),
    held: ordered.flatMap(unit => {
      const why = hold.get(unit.id);
      return why === undefined ? [] : [{ unit: unit.id, project: unit.project, tasks: [...unit.tasks], why }];
    }),
  };
}
