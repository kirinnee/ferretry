/**
 * ONE AGENT PER UNIT (Work wiring W1, E6h). A unit (W2) is the set of tasks one agent builds on one branch, in order. The SCHEDULER enforces it,
 * so every gate it has (open blocks, deadline, capacity, spend) applies to a step the same way: of a unit's ready steps only the first the
 * scheduler admits runs, and none runs while a worker holds a step of the unit at `work`. This file only READS the facts the scheduler
 * needs, from the tasks and the ONE occupancy list (`occupancyOf`: assignees, live round roles and open intents). Pure: the caller hands over
 * the tasks and the holdings.
 *
 * - A step is READY when it is a leaf Work task at `work` that nobody holds (no assignee, no live round, no open intent), and is not a make or
 *   watch task (their rounds or timer are the lead's own).
 * - A unit is ACTIVE while a worker holds a step of it at `work`: a live assignee, a live round role or an open start or hand-over.
 * - The CANDIDATE agents of a ready step are the live ferrets that hold another step of its unit (built or proving: they are idle) or that held
 *   a task it waits for (a finished predecessor, which is in no unit, so the unit alone would lose its agent), and are busy on no step at
 *   `work` anywhere. The caller keeps the ones it can hand the step to (a live helper, never the lead).
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { isOrderedKind } from './holder-action.ts';
import { type Holding, busyFerretsOf } from './occupancy.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';
import { deriveUnits, unitTasksOf } from './units.ts';

export interface UnitSteps {
  /** The unit every eligible step belongs to (`unit-F1`; a task alone is a unit of one). */
  readonly units: ReadonlyMap<TaskId, string>;
  /** Each step's place in its unit's build order (0 is built first). */
  readonly order: ReadonlyMap<TaskId, number>;
  /** The units a worker holds a step of at `work`: no other step of them starts. */
  readonly active: ReadonlySet<string>;
  /** A ready step and the idle live ferrets that could take it, in a stable order. */
  readonly candidates: ReadonlyMap<TaskId, readonly string[]>;
}

/** What the rule reads besides the eligible tasks. */
export interface UnitContext {
  /** Every Work task (the parents the leaf test needs, whatever their stage). Default: the eligible tasks. */
  readonly all?: readonly Task[];
  /** The live ferrets: a continuity source that has stopped is no candidate. */
  readonly live?: ReadonlySet<string>;
  /** Ferrets a hand-over to them was given up on, by the step: never offered it again. */
  readonly abandoned?: ReadonlyMap<TaskId, string>;
}

/** The stage a task stands at for the scheduler: a stalled task stands where it resumes to. */
const stageOf = (task: WorkTask): string =>
  task.work.stage === 'stalled' ? (task.work.resumeTo ?? 'stalled') : task.work.stage;

/** The parents among the tasks: a task some other task names as its parent is no step, whatever stage it stands at. */
export const parentsOf = (tasks: readonly Task[]): ReadonlySet<TaskId> =>
  new Set(tasks.filter(isWorkTask).flatMap(task => (task.parent === null ? [] : [task.parent.id])));

/** The tasks somebody holds: the ONE occupancy list's tasks. */
export const heldTasksOf = (holdings: readonly Holding[]): ReadonlySet<TaskId> =>
  new Set(holdings.map(row => row.task));

/** The tasks a WORKER holds (a holder that is not idle). */
const workedTasksOf = (holdings: readonly Holding[]): ReadonlySet<TaskId> =>
  new Set(holdings.filter(row => row.idle !== true).map(row => row.task));

/** THE readiness rule of a step (the planner reads it too): a leaf at `work`, nobody holds it, and it is no make or watch task. */
export const isReadyStep = (task: WorkTask, held: ReadonlySet<TaskId>, parents: ReadonlySet<TaskId>): boolean =>
  stageOf(task) === 'work' && !parents.has(task.id) && !held.has(task.id) && !isOrderedKind(task.work.kind);

export function unitStepsOf(
  eligible: readonly Task[],
  holdings: readonly Holding[],
  context: UnitContext = {},
): UnitSteps {
  const work = eligible.filter(isWorkTask);
  const byId = new Map(work.map(task => [task.id, task]));
  const parents = parentsOf(context.all ?? eligible);
  const held = heldTasksOf(holdings);
  const worked = workedTasksOf(holdings);
  const busy = busyFerretsOf(holdings);
  const live = context.live ?? new Set(holdings.map(row => row.ferret));
  // Finished holdings keep their former file/wait relationship through W2's own rule. They never widen the eligible units.
  const all = [...new Map([...eligible, ...(context.all ?? [])].map(task => [task.id, task])).values()].filter(
    isWorkTask,
  );
  const completed = all.filter(task => task.work.stage === 'done' && task.dropped === null);
  const continuity = new Map<TaskId, readonly WorkTask[]>();
  for (const unit of deriveUnits(
    unitTasksOf([...work, ...completed]).map(task =>
      task.stage === 'done' ? { ...task, stage: 'proven' as const } : task,
    ),
  )) {
    const sources = completed.filter(task => unit.tasks.includes(task.id));
    for (const id of unit.tasks) continuity.set(id, sources);
  }
  const units = new Map<TaskId, string>();
  const order = new Map<TaskId, number>();
  const active = new Set<string>();
  const candidates = new Map<TaskId, readonly string[]>();
  for (const unit of deriveUnits(unitTasksOf(work))) {
    const members = unit.tasks.flatMap(id => byId.get(id) ?? []);
    members.forEach((member, index) => {
      units.set(member.id, unit.id);
      order.set(member.id, index);
    });
    if (members.some(task => stageOf(task) === 'work' && !parents.has(task.id) && worked.has(task.id)))
      active.add(unit.id);
    const idle = members.flatMap(task =>
      parents.has(task.id) || task.assignee === null || !live.has(task.assignee) || busy.has(task.assignee)
        ? []
        : [task.assignee],
    );
    for (const step of members.filter(task => isReadyStep(task, held, parents))) {
      const previous = (continuity.get(step.id) ?? []).flatMap(task => (task.assignee === null ? [] : [task.assignee]));
      const found = [...new Set([...idle, ...previous])]
        .filter(ferret => live.has(ferret) && !busy.has(ferret) && context.abandoned?.get(step.id) !== ferret)
        .sort();
      if (found.length > 0) candidates.set(step.id, found);
    }
  }
  return { units, order, active, candidates };
}
