/**
 * ONE AGENT PER UNIT (Work wiring W1). A unit (W2) is the set of tasks one agent builds on one branch, in order. So the scheduler does not
 * start a second agent on a unit that has one: of the READY steps of a unit only the FIRST can run, and when the unit's agent is idle (it
 * finished its last step and is still alive) that same agent takes the step, with no new ferret and no new place. Pure: the caller hands
 * over the tasks and the live roster.
 *
 * - A step is READY when it is a leaf Work task at `work` (or stalled on its way back to it) that no live ferret holds, and is not a make
 *   or watch task (their rounds or timer are the lead's own).
 * - A step is ACTIVE when a live ferret holds it at `work`: the unit is busy, and every ready step of it waits for it.
 * - With nothing active, the first ready step in the unit's build order runs; the others wait for it. If some other step of the unit is held
 *   by a live ferret that holds no step at `work` anywhere (an idle agent: its steps are built or proving), that ferret takes it.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { isOrderedKind } from './holder-action.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';
import { deriveUnits, unitTasksOf } from './units.ts';

export interface UnitSteps {
  /** A ready step and the step of its unit it waits for. */
  readonly waits: ReadonlyMap<TaskId, TaskId>;
  /** A ready step and the idle agent of its unit that takes it. */
  readonly agents: ReadonlyMap<TaskId, string>;
}

/** The stage a task stands at for the scheduler: a stalled task stands where it resumes to. */
const stageOf = (task: WorkTask): string =>
  task.work.stage === 'stalled' ? (task.work.resumeTo ?? 'stalled') : task.work.stage;

export function unitStepsOf(tasks: readonly Task[], live: ReadonlySet<string>): UnitSteps {
  const work = tasks.filter(isWorkTask);
  const byId = new Map(work.map(task => [task.id, task]));
  const parents = new Set(work.flatMap(task => (task.parent === null ? [] : [task.parent.id])));
  const held = (task: WorkTask): boolean => task.assignee !== null && live.has(task.assignee);
  const atWork = (task: WorkTask): boolean => stageOf(task) === 'work' && !parents.has(task.id);
  const ready = (task: WorkTask): boolean => atWork(task) && !held(task) && !isOrderedKind(task.work.kind);
  // A ferret that holds a step at `work` anywhere is busy: it can take no other.
  const busy = new Set(
    work.filter(task => atWork(task) && held(task)).flatMap(task => (task.assignee === null ? [] : [task.assignee])),
  );
  const waits = new Map<TaskId, TaskId>();
  const agents = new Map<TaskId, string>();
  for (const unit of deriveUnits(unitTasksOf(work))) {
    const members = unit.tasks.flatMap(id => byId.get(id) ?? []);
    const active = members.find(task => atWork(task) && held(task));
    const steps = members.filter(ready);
    const front = active ?? steps[0];
    if (front === undefined) continue;
    for (const step of steps) if (step.id !== front.id) waits.set(step.id, front.id);
    if (active !== undefined) continue;
    const agent = members.find(
      task =>
        task.id !== front.id &&
        !parents.has(task.id) &&
        task.assignee !== null &&
        live.has(task.assignee) &&
        !busy.has(task.assignee),
    )?.assignee;
    if (agent !== null && agent !== undefined) agents.set(front.id, agent);
  }
  return { waits, agents };
}
