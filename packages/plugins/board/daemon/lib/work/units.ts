/**
 * WORK UNITS (Work wiring W2): tasks that must be built by ONE agent on ONE branch. Pure: the caller hands over the tasks.
 *
 * A unit is derived, never drawn and never stored: union-find over two facts of the live tasks,
 * - a SHARED CLAIMED FILE (two tasks whose claims touch the same file or one inside the other's folder: the board's own
 *   `claimsClash`, so the unit rule and the clash queue cannot disagree about what "the same file" means), and
 * - a WAIT between two live tasks (`dependsOn`, open or freed: a freed wait still names a chain of one stack).
 *
 * WHY only LIVE tasks: a task joins the work graph only once it is shaped (owner rule, !A952). A task still in triage,
 * discovery or spec, a parked one and every finished one are in NO unit, so an unshaped task never moves a unit, and a wait
 * on a task outside the live set joins nothing. WHY the daemon's own claim waits are not edges: the clash queue writes them
 * FROM the claims, so they add nothing the files do not already say.
 *
 * Every function is total and deterministic: ties break by task id, so two reads of one board answer the same.
 */
import { claimsClash, normaliseClaim } from '../board/clash-queue.ts';
import type { BoardProjectId, CardStage, Task, TaskId } from '../../../contract/index.ts';
import { factsOf } from '../../../contract/index.ts';
import { type WorkUnit, type WorkUnitLink, workUnitIdOf } from '../../../contract/work-units.ts';

/** The stages a task stands in once it is shaped and not finished: ready or running, built or proving, or stalled for room. */
const LIVE_STAGES: ReadonlySet<CardStage> = new Set<CardStage>(['plans', 'work', 'built', 'proven', 'stalled']);

/** Whether a stage puts a task in a unit. */
const isUnitStage = (stage: CardStage): boolean => LIVE_STAGES.has(stage);

/** What the rule reads of a task. */
export interface UnitTask {
  readonly id: TaskId;
  /** The project it is on: a unit never spans two (the clash queue compares claims within a project only, and so does this). */
  readonly project: BoardProjectId;
  readonly stage: CardStage;
  /** The files it claims, as claimed. */
  readonly files: readonly string[];
  /** The tasks it waits for (this machine's), each once. */
  readonly waitsOn: readonly TaskId[];
}

/**
 * The rule's view of stored tasks: a task with no `work` block has no stage and is in no unit; a wait on a task of another
 * machine is no edge (its id is another machine's); the daemon's own claim waits are left out (see the file comment).
 */
export function unitTasksOf(tasks: readonly Task[]): readonly UnitTask[] {
  return tasks.flatMap(task => {
    if (task.work === undefined) return [];
    const claimWaits = factsOf(task).claimWaits.map(wait => wait.id);
    const waitsOn = task.dependsOn
      .filter(dependency => dependency.task.machineId === undefined || dependency.task.machineId === task.machineId)
      .map(dependency => dependency.task.id)
      .filter(id => !claimWaits.includes(id));
    return [
      {
        id: task.id,
        project: task.projectId,
        stage: task.work.stage,
        files: task.files,
        waitsOn: [...new Set(waitsOn)],
      },
    ];
  });
}

/** `F12` before `F100`: by number, then by kind letter, so the order is the one a person reads. */
const compareIds = (a: TaskId, b: TaskId): number => {
  const byNumber = Number(a.slice(1)) - Number(b.slice(1));
  if (byNumber !== 0) return byNumber;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** The first path of `left` that clashes with a path of `right`, with the spelling `left` claimed it in; `undefined` when none do. */
const clashingPath = (left: readonly string[], right: readonly string[]): string | undefined =>
  left.find(path => right.some(other => claimsClash(path, other)));

/** Union-find over task ids; the root of a set is its lowest id, so a set's name never depends on the order of the unions. */
class Sets {
  private readonly parent = new Map<TaskId, TaskId>();

  constructor(ids: readonly TaskId[]) {
    for (const id of ids) this.parent.set(id, id);
  }

  root(id: TaskId): TaskId {
    let at = id;
    for (let next = this.parent.get(at); next !== undefined && next !== at; next = this.parent.get(at)) at = next;
    return at;
  }

  /** Joins the sets of two tasks; `true` when they were two sets. */
  join(a: TaskId, b: TaskId): boolean {
    const [left, right] = [this.root(a), this.root(b)];
    if (left === right) return false;
    const [keep, fold] = compareIds(left, right) < 0 ? [left, right] : [right, left];
    this.parent.set(fold, keep);
    return true;
  }
}

/**
 * The members of one unit in the order they are built: every task after the tasks it waits for (Kahn's algorithm, ties by id).
 * Tasks on or behind a wait loop can never be placed; they are returned apart, in id order, so the unit can say so.
 */
function buildOrder(members: readonly UnitTask[]): {
  readonly order: readonly TaskId[];
  readonly cycle: readonly TaskId[];
} {
  const inside = new Set(members.map(member => member.id));
  const waits = new Map(members.map(member => [member.id, member.waitsOn.filter(id => inside.has(id))] as const));
  const placed = new Set<TaskId>();
  const order: TaskId[] = [];
  for (;;) {
    const next = [...inside]
      .filter(id => !placed.has(id) && (waits.get(id) ?? []).every(on => placed.has(on)))
      .sort(compareIds)[0];
    if (next === undefined) break;
    placed.add(next);
    order.push(next);
  }
  return { order, cycle: [...inside].filter(id => !placed.has(id)).sort(compareIds) };
}

/**
 * The units of these tasks, in the order of each unit's first task. A task outside the live stages is in none. Each unit lists
 * the links that JOINED it (one per union, so the list is a spanning tree of the unit, not every pair that happens to clash).
 */
export function deriveUnits(tasks: readonly UnitTask[]): readonly WorkUnit[] {
  const live = tasks.filter(task => isUnitStage(task.stage)).sort((a, b) => compareIds(a.id, b.id));
  const byId = new Map(live.map(task => [task.id, task] as const));
  const sets = new Sets(live.map(task => task.id));
  const links = new Map<TaskId, WorkUnitLink[]>();
  const remember = (link: WorkUnitLink, a: TaskId): void => {
    // The link is filed under a task of the set it joined; the unit's links are read back by root once every union is done.
    links.set(a, [...(links.get(a) ?? []), link]);
  };
  for (const task of live) {
    for (const on of [...task.waitsOn].sort(compareIds)) {
      if (byId.get(on)?.project === task.project && sets.join(task.id, on))
        remember({ kind: 'wait', task: task.id, on }, task.id);
    }
  }
  live.forEach((left, at) => {
    for (const right of live.slice(at + 1)) {
      const path = left.project === right.project ? clashingPath(left.files, right.files) : undefined;
      if (path !== undefined && sets.join(left.id, right.id))
        remember({ kind: 'file', tasks: [left.id, right.id], path }, left.id);
    }
  });
  // Every task of a unit is of one project (no union crosses projects), so the first to arrive names it.
  const members = new Map<TaskId, { readonly project: BoardProjectId; readonly group: UnitTask[] }>();
  for (const task of live) {
    const root = sets.root(task.id);
    const unit = members.get(root) ?? { project: task.project, group: [] };
    unit.group.push(task);
    members.set(root, unit);
  }
  return [...members].map(([root, { project, group }]) => {
    const { order, cycle } = buildOrder(group);
    const claimed = new Set(group.flatMap(task => task.files).map(file => normaliseClaim(file) || '.'));
    return {
      id: workUnitIdOf(root),
      project,
      tasks: [...order, ...cycle],
      files: [...claimed].sort(),
      links: group.flatMap(task => links.get(task.id) ?? []),
      cycle: [...cycle],
    };
  });
}
