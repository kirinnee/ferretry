/**
 * The trains read (Work wiring W3): the tasks that can be in a unit, handed through the work units rule (W2) and the train rule, as
 * the route answers it. A read: it writes nothing, so looking at the trains never changes them. Units are derived here from the same
 * tasks by the same rule `fy board units` reads, so the two answers cannot disagree about which tasks are one unit.
 */
import type { CardStage, Task, TaskId } from '../../../contract/index.ts';
import { DEFAULT_TRAIN_CAP, type WorkTrainsReport } from '../../../contract/work-trains.ts';
import type { WorkUnit, WorkUnitId } from '../../../contract/work-units.ts';
import { factsOf, kindOfUntil } from '../../../contract/index.ts';
import { BoardIndex, dependencyStatus, type LaneSets } from '../board/graph.ts';
import type { BoardStore } from '../board/ports.ts';
import { composeTrains, type TrainUnit, type UnitWait } from './trains.ts';
import { deriveUnits, UNIT_READ_STAGES, unitTasksOf } from './units.ts';

/** The stages of a task whose change has already merged (built is "merged green", proven is built and proved): nothing of it is left to ride a train. */
const SHIPPED_STAGES: ReadonlySet<CardStage> = new Set<CardStage>(['built', 'proven']);

/**
 * The block kind of a stacked task's wait on the task below it (`work/stack.ts` of E23, which writes the row). Spelled here and not
 * imported because E23 is not merged yet; the one place to point at its constant once it is.
 */
const STACK_KIND = 'stack-after';

/** Every task a unit holds is Work, so a wait's status needs no lane set: a legacy blocker with none reads as not done. */
const NO_LANES: LaneSets = new Map();

/**
 * Whether a task is ready to merge: it is being made (stage `work`) and has an open pull request, none of its open ones is a draft,
 * and every open one has passing checks. A task with no open pull request, a draft or red checks is still being built.
 */
export const isReadyToMerge = (task: Task): boolean => {
  const open = task.links.prs.filter(pr => pr.state === 'open');
  return task.work?.stage === 'work' && open.length > 0 && open.every(pr => !pr.draft && pr.checks === 'passing');
};

/**
 * What the rule reads of each unit: the tasks still to merge (a task built or proven has merged already), whether each is ready, and
 * every wait of those tasks that still holds. A unit whose tasks have all merged has nothing to ride and is left out; a wait on a task
 * of such a unit, or of no unit, that has not finished is an open wait.
 */
export function trainUnitsOf(
  units: readonly WorkUnit[],
  tasks: readonly Task[],
  machineId: string,
): readonly TrainUnit[] {
  const index = new BoardIndex(tasks, machineId);
  const toMerge = (unit: WorkUnit): readonly Task[] =>
    unit.tasks.flatMap(id => index.get({ id }) ?? []).filter(task => !SHIPPED_STAGES.has(task.work?.stage ?? 'triage'));
  const riding = units.filter(unit => toMerge(unit).length > 0);
  const unitOf = new Map<TaskId, WorkUnitId>(
    riding.flatMap(unit => toMerge(unit).map(task => [task.id, unit.id] as const)),
  );
  return riding.map(unit => {
    const members = toMerge(unit);
    const waits = new Map<WorkUnitId, UnitWait>();
    const openWaits: { task: TaskId; on: TaskId }[] = [];
    for (const task of members) {
      // The daemon's own claim waits are the clash queue's: they say again what the claimed files say (W2 reads them as order only).
      const claimWaits = factsOf(task).claimWaits.map(wait => wait.id);
      for (const dependency of task.dependsOn) {
        if (!index.isLocal(dependency.task) || claimWaits.includes(dependency.task.id)) continue;
        if (dependencyStatus(dependency, index, NO_LANES) === 'freed') continue;
        const on = unitOf.get(dependency.task.id);
        if (on === unit.id) continue;
        if (on === undefined) {
          openWaits.push({ task: task.id, on: dependency.task.id });
          continue;
        }
        const stack = kindOfUntil(dependency.until) === STACK_KIND && (waits.get(on)?.stack ?? true);
        waits.set(on, { on, stack });
      }
    }
    return {
      id: unit.id,
      project: unit.project,
      tasks: members.map(task => task.id),
      files: unit.files,
      building: members.filter(task => !isReadyToMerge(task)).map(task => task.id),
      cycle: unit.cycle,
      openWaits,
      waits: [...waits.values()],
    };
  });
}

export interface WorkTrainsPorts {
  /** The board's tasks by stage, and any task by id (a wait names tasks outside the eligible stages). */
  readonly store: Pick<BoardStore, 'workAt' | 'many'>;
  /** This machine's id (a wait on a task of another machine is no wait of a train). */
  readonly machineId: () => string | undefined;
  /** The injected clock's instant. */
  readonly now: () => string;
}

export class WorkTrainsRead {
  constructor(
    private readonly ports: WorkTrainsPorts,
    private readonly cap: number = DEFAULT_TRAIN_CAP,
  ) {}

  async read(): Promise<WorkTrainsReport> {
    const eligible = await this.ports.store.workAt(UNIT_READ_STAGES);
    const have = new Set(eligible.map(task => task.id));
    // A wait names tasks outside the eligible stages (a spec being written, a task that is done): read them, so a wait on a finished task is freed and not "missing".
    const named = [...new Set(eligible.flatMap(task => task.dependsOn.map(dependency => dependency.task.id)))].filter(
      id => !have.has(id),
    );
    const tasks = [...eligible, ...(named.length === 0 ? [] : await this.ports.store.many(named))];
    const plan = composeTrains(
      trainUnitsOf(deriveUnits(unitTasksOf(eligible)), tasks, this.ports.machineId() ?? eligible[0]?.machineId ?? ''),
      this.cap,
    );
    return { at: this.ports.now(), cap: this.cap, trains: [...plan.trains], held: [...plan.held] };
  }
}
