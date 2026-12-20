/**
 * WORK UNITS (Work wiring W2): tasks that must be built by ONE agent on ONE branch. Pure: the caller hands over the tasks.
 *
 * A unit is derived, never drawn and never stored: union-find over two facts of the eligible tasks,
 * - a SHARED CLAIMED FILE (two tasks whose claims touch the same file or one inside the other's folder: the clash queue's own
 *   `claimsClash` semantics, so the unit rule and the clash queue cannot disagree about what "the same file" means; the claims
 *   are normalised ONCE with its `normaliseClaim` and indexed per project by path segment, never compared pair by pair), and
 * - a WAIT between two eligible tasks (`dependsOn`, open or freed: a freed wait still names a chain of one stack).
 *
 * WHY only ELIGIBLE tasks: a task joins the work graph only once it is shaped (owner rule, !A952). Eligibility is ONE rule
 * ({@link isEligible}) over the task's EFFECTIVE stage: plans, work, built or proven. A stalled task counts as the stage it
 * resumes to (`resumeTo`), so a spec that stalled is still an unshaped spec, and an old stalled row with no `resumeTo` is not
 * eligible. A task still in triage, discovery or spec, a parked one and every finished one are in NO unit, so an unshaped task
 * never moves a unit, and a wait on a task that is not eligible joins nothing. The read asks the store for exactly this set
 * ({@link UNIT_READ_STAGES}), never "the open tasks and whatever a wait names".
 *
 * WHY the waits the clash queue stored ARE edges: they say which task goes FIRST (the queue's order is by who claimed first, not by
 * id) and they can name a task the files never would (the card whose PR ships a helper's claim). The files join the cards; the
 * waits give the unit its order and its shipping card.
 *
 * Every function is total and deterministic: ties break by task id, so two reads of one board answer the same.
 */
import { normaliseClaim } from '../board/clash-queue.ts';
import type { BoardProjectId, CardStage, Task, TaskId } from '../../../contract/index.ts';
import { type WorkUnit, type WorkUnitLink, workUnitIdOf } from '../../../contract/work-units.ts';

/** The stages a task stands in once it is shaped and not finished: ready or running, or built or proving. */
const ELIGIBLE_STAGES: ReadonlySet<CardStage> = new Set<CardStage>(['plans', 'work', 'built', 'proven']);

/**
 * The stages the units read asks the store for: the eligible ones (`proven` lives in the closed lane, which an "open" read
 * leaves out) and `stalled`, whose effective stage is its `resumeTo` ({@link unitTasksOf}).
 */
export const UNIT_READ_STAGES: readonly CardStage[] = [...ELIGIBLE_STAGES, 'stalled'];

/** THE eligibility rule: whether an effective stage puts a task in a unit. */
const isEligible = (stage: CardStage): boolean => ELIGIBLE_STAGES.has(stage);

/** What the rule reads of a task. */
export interface UnitTask {
  readonly id: TaskId;
  /** The project it is on: a unit never spans two (the clash queue compares claims within a project only, and so does this). */
  readonly project: BoardProjectId;
  /** The EFFECTIVE stage: a stalled task stands where it resumes to (see {@link unitTasksOf}). */
  readonly stage: CardStage;
  /** The files it claims, as claimed. */
  readonly files: readonly string[];
  /** The tasks it waits for (this machine's), each once. */
  readonly waitsOn: readonly TaskId[];
}

/**
 * The rule's view of stored tasks: a task with no `work` block has no stage and is in no unit; a STALLED task stands at the stage
 * it resumes to (`resumeTo`), and one with none is left as `stalled`, which is no eligible stage; a wait on a task of another
 * machine is no edge (its id is another machine's). Every stored wait counts, the clash queue's own included (see the file comment).
 */
export function unitTasksOf(tasks: readonly Task[]): readonly UnitTask[] {
  return tasks.flatMap(task => {
    if (task.work === undefined) return [];
    const waitsOn = task.dependsOn
      .filter(dependency => dependency.task.machineId === undefined || dependency.task.machineId === task.machineId)
      .map(dependency => dependency.task.id);
    return [
      {
        id: task.id,
        project: task.projectId,
        stage: task.work.stage === 'stalled' ? (task.work.resumeTo ?? 'stalled') : task.work.stage,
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

/** Union-find over task ids; the root of a set is its lowest id, so a set's name never depends on the order of the unions. */
class Sets {
  private readonly parent = new Map<TaskId, TaskId>();

  constructor(ids: readonly TaskId[]) {
    for (const id of ids) this.parent.set(id, id);
  }

  root(id: TaskId): TaskId {
    let at = id;
    for (let next = this.parent.get(at); next !== undefined && next !== at; next = this.parent.get(at)) at = next;
    // Every task on the way now points straight at the root, so a long chain is walked once.
    for (let walk = id; walk !== at; ) {
      const next = this.parent.get(walk) as TaskId;
      this.parent.set(walk, at);
      walk = next;
    }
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
  const remaining = new Map<TaskId, number>();
  const dependents = new Map<TaskId, TaskId[]>();
  for (const member of members) {
    const on = new Set(member.waitsOn.filter(id => inside.has(id)));
    remaining.set(member.id, on.size);
    for (const target of on) dependents.set(target, [...(dependents.get(target) ?? []), member.id]);
  }
  const ready = [...inside].filter(id => remaining.get(id) === 0).sort(compareIds);
  const order: TaskId[] = [];
  // The ready tasks stay in id order; a task is only sorted in when it becomes ready, never once per step.
  for (let head = 0; head < ready.length; head += 1) {
    order.push(ready[head] as TaskId);
    let freed = false;
    for (const dependent of dependents.get(ready[head] as TaskId) ?? []) {
      const left = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, left);
      if (left === 0) {
        ready.push(dependent);
        freed = true;
      }
    }
    if (freed) ready.push(...ready.splice(head + 1).sort(compareIds));
  }
  const placed = new Set(order);
  return { order, cycle: [...inside].filter(id => !placed.has(id)).sort(compareIds) };
}

/**
 * One project's claims by path segment: a node holds the tasks that claim exactly that path, and a claim on a folder is the
 * node above the claims inside it. The root node is the repository root (`.`), which every path sits under.
 */
interface ClaimNode {
  readonly children: Map<string, ClaimNode>;
  /** Who claims exactly this path, in the order they were added; the first stands for them all (they are one set). */
  readonly owners: TaskId[];
}

const newNode = (): ClaimNode => ({ children: new Map(), owners: [] });

/** The segments of a claim, normalised once: the repository root has none. */
const segmentsOf = (claim: string): readonly string[] => {
  const normal = normaliseClaim(claim);
  return normal === '' ? [] : normal.split('/');
};

/**
 * The units of these tasks, in the order of each unit's first task. A task that is not eligible is in none. Each unit lists
 * the links that JOINED it (one per union, so the list is a spanning tree of the unit, not every pair that happens to clash).
 *
 * File claims: every claim is added to its project's tree (tasks that claim the SAME path are joined there), then each claim
 * is joined with the owner of every folder above it. That finds every pair `claimsClash` would (equal paths, or one a folder of
 * the other, the root clashing with all) in a number of steps that grows with the claims and their depth, never with the pairs.
 */
export function deriveUnits(tasks: readonly UnitTask[]): readonly WorkUnit[] {
  const live = tasks.filter(task => isEligible(task.stage)).sort((a, b) => compareIds(a.id, b.id));
  const byId = new Map(live.map(task => [task.id, task] as const));
  const sets = new Sets(live.map(task => task.id));
  const links = new Map<TaskId, WorkUnitLink[]>();
  const remember = (link: WorkUnitLink, a: TaskId): void => {
    // The link is filed under a task of the set it joined; the unit's links are read back by root once every union is done.
    const mine = links.get(a) ?? [];
    mine.push(link);
    links.set(a, mine);
  };
  for (const task of live) {
    for (const on of [...task.waitsOn].sort(compareIds)) {
      if (byId.get(on)?.project === task.project && sets.join(task.id, on))
        remember({ kind: 'wait', task: task.id, on }, task.id);
    }
  }
  const trees = new Map<BoardProjectId, ClaimNode>();
  const claims = live.flatMap(task => task.files.map(file => ({ task, file, segments: segmentsOf(file) })));
  const joinFile = (a: TaskId, b: TaskId, path: string): void => {
    if (sets.join(a, b)) remember({ kind: 'file', tasks: compareIds(a, b) < 0 ? [a, b] : [b, a], path }, a);
  };
  for (const { task, file, segments } of claims) {
    let node = trees.get(task.project) ?? newNode();
    trees.set(task.project, node);
    for (const segment of segments) {
      const next = node.children.get(segment) ?? newNode();
      node.children.set(segment, next);
      node = next;
    }
    const first = node.owners[0];
    if (first !== undefined) joinFile(first, task.id, file);
    node.owners.push(task.id);
  }
  for (const { task, file, segments } of claims) {
    // Every folder above the claim (the root included), not the claim's own path: the owner of each is one set already.
    let node = trees.get(task.project) as ClaimNode;
    for (const segment of [null, ...segments.slice(0, -1)]) {
      if (segment !== null) node = node.children.get(segment) as ClaimNode;
      const above = node.owners[0];
      if (above !== undefined && segments.length > 0) joinFile(above, task.id, file);
    }
  }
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
