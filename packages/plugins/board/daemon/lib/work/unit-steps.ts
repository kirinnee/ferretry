/**
 * ONE AGENT PER UNIT (Work wiring W1, E6h). A unit (W2) is the set of tasks one agent builds on one branch, in order. The SCHEDULER enforces it,
 * so every gate it has (open blocks, deadline, capacity, spend) applies to a step the same way: of a unit's ready steps only the first the
 * scheduler admits runs, and none runs while a live ferret works a step of the unit at `work`. This file only READS the facts the scheduler
 * needs, from the tasks and the live roster. Pure: the caller hands over the tasks.
 *
 * - A step is READY when it is a leaf Work task at `work` (or stalled on its way back to it) that no live ferret holds, and is not a make or
 *   watch task (their rounds or timer are the lead's own).
 * - A unit is ACTIVE while a live ferret holds a step of it at `work`.
 * - The CANDIDATE agents of a ready step are the live ferrets that hold another step of its unit (built or proving: they are idle) or that held
 *   a task it waits for (a finished predecessor, which is in no unit, so the unit alone would lose its agent), and are busy on no step at
 *   `work` anywhere. The caller keeps the ones it can hand the step to (a live helper, never the lead).
 */
import type { RoundRole, Task, TaskId } from '../../../contract/index.ts';
import { isOrderedKind } from './holder-action.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';
import { deriveUnits, unitTasksOf } from './units.ts';

export interface UnitSteps {
  /** The unit every eligible step belongs to (`unit-F1`; a task alone is a unit of one). */
  readonly units: ReadonlyMap<TaskId, string>;
  /** The units a live ferret works a step of at `work`: no other step of them starts. */
  readonly active: ReadonlySet<string>;
  /** A ready step and the idle live ferrets that could take it, in a stable order. */
  readonly candidates: ReadonlyMap<TaskId, readonly string[]>;
}

/** What the rule reads besides the eligible tasks. */
export interface UnitContext {
  /** Every Work task (the parents the leaf test needs, whatever their stage). Default: the eligible tasks. */
  readonly all?: readonly Task[];
  /** Current live round roles: a helper in any role is busy, even if its completed task still supplies continuity. */
  readonly roles?: readonly RoundRole[];
}

/** The stage a task stands at for the scheduler: a stalled task stands where it resumes to. */
const stageOf = (task: WorkTask): string =>
  task.work.stage === 'stalled' ? (task.work.resumeTo ?? 'stalled') : task.work.stage;

/** The parents among the tasks: a task some other task names as its parent is no step, whatever stage it stands at. */
export const parentsOf = (tasks: readonly Task[]): ReadonlySet<TaskId> =>
  new Set(tasks.filter(isWorkTask).flatMap(task => (task.parent === null ? [] : [task.parent.id])));

/** Whether a task is held by a live ferret. */
const heldBy = (task: WorkTask, live: ReadonlySet<string>): boolean =>
  task.assignee !== null && live.has(task.assignee);

/** A step that a live ferret works at `work`. */
const working = (task: WorkTask, live: ReadonlySet<string>, parents: ReadonlySet<TaskId>): boolean =>
  stageOf(task) === 'work' && !parents.has(task.id) && heldBy(task, live);

/** THE readiness rule of a step (the planner reads it too): a leaf at `work`, nobody live holds it, and it is no make or watch task. */
export const isReadyStep = (task: WorkTask, live: ReadonlySet<string>, parents: ReadonlySet<TaskId>): boolean =>
  stageOf(task) === 'work' && !parents.has(task.id) && !heldBy(task, live) && !isOrderedKind(task.work.kind);

/** Helpers that cannot take another step: all unfinished holdings and live round roles share this rule. */
export function busyFerretsOf(
  tasks: readonly Task[],
  roles: readonly RoundRole[],
  live: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set([
    ...tasks
      .filter(isWorkTask)
      .filter(
        task =>
          task.dropped === null &&
          task.assignee !== null &&
          (!['built', 'proven', 'done', 'superseded'].includes(stageOf(task)) || task.work.proof !== undefined),
      )
      .flatMap(task => (task.assignee === null ? [] : [task.assignee])),
    ...roles.map(role => role.ferret).filter(ferret => live.has(ferret)),
  ]);
}

export function unitStepsOf(
  eligible: readonly Task[],
  live: ReadonlySet<string>,
  context: UnitContext = {},
): UnitSteps {
  const work = eligible.filter(isWorkTask);
  const byId = new Map(work.map(task => [task.id, task]));
  const parents = parentsOf(context.all ?? eligible);
  // Every unfinished held step and live round role makes a helper busy, across projects and stages.
  const all = [...new Map([...eligible, ...(context.all ?? [])].map(task => [task.id, task])).values()].filter(
    isWorkTask,
  );
  const busy = busyFerretsOf(all, context.roles ?? [], live);
  // Finished holdings keep their former file/wait relationship through W2's own rule. They never widen the eligible units.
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
  const active = new Set<string>();
  const candidates = new Map<TaskId, readonly string[]>();
  for (const unit of deriveUnits(unitTasksOf(work))) {
    const members = unit.tasks.flatMap(id => byId.get(id) ?? []);
    for (const member of members) units.set(member.id, unit.id);
    if (members.some(task => working(task, live, parents))) active.add(unit.id);
    const idle = members.flatMap(task =>
      parents.has(task.id) || task.assignee === null || !live.has(task.assignee) || busy.has(task.assignee)
        ? []
        : [task.assignee],
    );
    for (const step of members.filter(task => isReadyStep(task, live, parents))) {
      const previous = (continuity.get(step.id) ?? []).flatMap(task => (task.assignee === null ? [] : [task.assignee]));
      const found = [...new Set([...idle, ...previous])]
        .filter(
          ferret =>
            live.has(ferret) &&
            !busy.has(ferret) &&
            !(step.work.delivery?.abandoned === true && step.work.delivery.ferret === ferret),
        )
        .sort();
      if (found.length > 0) candidates.set(step.id, found);
    }
  }
  return { units, active, candidates };
}
