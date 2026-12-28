/**
 * From the stored tasks to what the scheduler reads (Work wiring E5). Pure: the caller hands over the tasks, the index
 * they sit in and the facts the board cannot see (the occupancy list of who works what, the day's spend, the settings).
 *
 * Each rule has a reason:
 * - The STATE is derived from the stage, and never `blocked` (B1). A stored "blocked" would drift from the blocks; the
 *   scheduler reads the blocks themselves, so a task with an open block is simply never assigned.
 * - A FINISHED task (done, or any end in `UNBUILT_ENDS`: failed, dropped, superseded) passes `emergency: false` (B5): an emergency flag left on an ended ancestor must not lift the tasks
 *   below it for ever.
 * - The TOPIC is the one stored on the top task (`effectiveTopicOf`); a child never carries its own.
 * - EVERY project gets a capacity (B13): its own entry, else the default. Nothing is "no entry".
 * - A project LEFT ALONE (a money figure the scheduler cannot hold) starts nothing, but its running tasks
 *   still hold their slots: they stay in the occupancy every ceiling counts, and are named `notPreemptible` so no emergency
 *   takes a slot from them (a slot is never freed by a pass that could not read that project).
 * - OCCUPANCY is ONE list of `{ferret, task, project}` holdings (`occupancyOf`), and a task with any holder is running whatever its
 *   assignee's state. Each holder is one entry of its card: a round ferret is a helper on a leaf or a parent alike (a worker, never a lead that
 *   lends its slot), an assignee is a helper on a leaf and a lead on a parent. A holding whose task is no card in that project (closed,
 *   archived, unmarked) is a stand-in card placed in the project the holding names: its ferret keeps its slot there.
 * - A task that must STAY stalled (`keep`) is read as parked and lifts no emergency: it is as if it were not there.
 * - SPEND is read only where a limit is set. A scope with no `usdPerDay` is passed no limit and no spent figure, and a
 *   task's cost is the configured minimum only where a limit applies, so with nothing limited nothing ever stalls for money.
 */
import { type Instant, InstantSchema, type Result } from '@ferretry/std';
import {
  type Task,
  type TaskId,
  type WorkConfig,
  MAX_USD_FIGURE,
  kindOfUntil,
  openNonCardBlocks,
  projectMaxRunning,
  projectUsdPerDay,
  topicKey,
} from '../../../contract/index.ts';
import { dependencyStatus, type BoardIndex } from '../board/graph.ts';
import { isFinished } from './finished.ts';
import { isOrderedKind } from './holder-action.ts';
import type { Holding } from './occupancy.ts';
import { freedEventOf } from './open.ts';
import { effectiveTopicOf } from './view-facts.ts';
import { parseScheduleInput, type ScheduleInput, type SchedulerState } from './types.ts';

/** Whole USD micros (1 USD = 1_000_000): every money figure past the config is an integer, so sums are exact. */
const toMicros = (usd: number): number => Math.round(usd * 1_000_000);

/** The most micros a figure may be: the contract's one bound (`MAX_USD_FIGURE`), in micros. */
const MAX_MICROS = toMicros(MAX_USD_FIGURE);

/** Whether a figure of micros is one the scheduler can hold: a whole number, not negative, within the contract's bound. */
const holdable = (micros: number): boolean => Number.isSafeInteger(micros) && micros >= 0 && micros <= MAX_MICROS;

/** What was spent today, in USD MICROS, on the scopes a limit was set for (others are absent: they are never read). */
export interface SpentToday {
  readonly machineMicros: number | undefined;
  readonly byProjectMicros: ReadonlyMap<string, number>;
  /** The scopes a read was asked for and could not answer, each on its own; absent when every scope asked was read. */
  readonly unread?: { readonly machine: boolean; readonly projects: ReadonlySet<string> };
  /** What is not exact in the figures above, by scope; a scope with nothing to say is absent. */
  readonly doubt?: { readonly machine?: SpendDoubt; readonly projects: ReadonlyMap<string, SpendDoubt> };
}

/** What a scope's figure cannot say: the ferrets nobody can price, and how many stand in it at the most they can have cost. */
export interface SpendDoubt {
  readonly noPrice: number;
  /** The first of the ferrets with no known price. */
  readonly named: readonly { readonly ferret: string; readonly model?: string }[];
  /** A price for its model is all that EVERY one of them lacks. */
  readonly onlyPricesMissing?: true;
  readonly uncertain: number;
}

const doubtOf = (doubt: SpendDoubt | undefined) =>
  doubt === undefined ? {} : { noPriceToday: doubt.noPrice, uncertainToday: doubt.uncertain };

/** Every fact besides the tasks that the mapping reads. */
export interface PlanFacts {
  readonly index: BoardIndex;
  /** Who works what right now: the ONE occupancy list of the tick (`occupancyOf`), one row per live ferret and task. */
  readonly holdings: readonly Holding[];
  /**
   * The stalled tasks that must STAY stalled this tick (a spend limit applies and today's spend is unknown). They are read as if
   * they were not there: they neither reserve a slot nor name a victim. Absent is none.
   */
  readonly keep?: ReadonlySet<string>;
  /**
   * How many ferrets a task's ACTIVE run holds or will launch in all (its helper, its builder or fixer and its reviewers), for the
   * tasks a taker knows a run of. The plan keeps every one of them that is not live yet reserved until the run ends, by RUN: whoever holds
   * the task and whether it has children. Absent: no run.
   */
  readonly startFerrets?: ReadonlyMap<string, number>;
  /**
   * The tasks whose rounds go on, also at a moment when none of their ferrets is live (the builder is done, its reviewers are not there yet).
   * Such a task runs: it waits for no place and is never stalled, which would end its run.
   */
  readonly going?: ReadonlySet<string>;
  /**
   * Whether a dispatcher acts on this plan (see the planner's `dispatching`): the plan then pauses nothing and a make or watch task
   * nobody holds waits, taking no place. Absent: a plain reading.
   */
  readonly dispatching?: boolean;
  /** One agent per unit (W1): the unit of each step, the units a live ferret works, and the idle agent that takes a ready step. Absent: none. */
  readonly units?: {
    readonly of: ReadonlyMap<string, string>;
    readonly order: ReadonlyMap<string, number>;
    readonly active: ReadonlySet<string>;
    readonly carriers: ReadonlyMap<string, string>;
  };
  /** Tasks whose start was refused and whose refusal still stands (no topic lead, no folder, no start authority, a refused start), each with why: they wait and take no place (E6h). */
  readonly cannotStart?: ReadonlyMap<string, string>;
  readonly work: WorkConfig;
  readonly spent: SpentToday;
}

/** The tasks the scheduler plans over: the ones that carry a `work` block. A task with none is an unmarked legacy task. */
export type WorkTask = Task & { readonly work: NonNullable<Task['work']> };
export const isWorkTask = (task: Task): task is WorkTask => task.work !== undefined;

/**
 * The state of a Work task as the scheduler reads it. `stalled` counts only on a task that returns to `work` (the one
 * stage a plan starts); one that would return elsewhere is somebody else's phase, as is every stage but `work` and `stalled`.
 * A task in `work`, or `stalled` on its way back to it, whose ferret is live is `running`: a stalled task a ferret already
 * works is not waiting for a slot, it holds one (the plan's resume rule then moves it back to `work`).
 */
export const stateOfTask = (task: WorkTask, running: boolean): SchedulerState => {
  const work = task.work;
  if (task.dropped !== null) return 'dropped';
  switch (work.stage) {
    case 'triage':
    case 'discovery':
    case 'parked':
    case 'done':
    case 'superseded':
    case 'dropped':
    case 'failed':
      return work.stage;
    case 'spec':
    case 'plans':
      return 'spec';
    case 'work':
      return running ? 'running' : 'ready';
    case 'built':
      return work.proof === undefined ? 'built' : 'proving';
    case 'proven':
      return 'built';
    case 'stalled':
      return work.resumeTo === 'work' ? (running ? 'running' : 'stalled') : 'parked';
  }
};

/** When a stand-in card was made: it has no age (nothing ranks it). */
const STAND_IN_CREATED = InstantSchema.parse('1970-01-01T00:00:00.000Z');

/** Which machine-wide money figure (a limit, today's spend, a task's minimum cost) the scheduler cannot hold, in words; none when all can be. */
const machineFault = (facts: PlanFacts): string | undefined => {
  const limit = facts.work.capacity.machine.usdPerDay;
  const figures: readonly [string, number][] = [
    ['the machine spend limit', limit === undefined ? 0 : toMicros(limit)],
    ['what was spent today on the machine', facts.spent.machineMicros ?? 0],
    ['the minimum cost of a task', toMicros(facts.work.minCostUsd)],
  ];
  return figures.find(([, micros]) => !holdable(micros))?.[0];
};

/**
 * The projects the scheduler is told to leave alone this tick, each with why: a project whose
 * money figures the scheduler cannot hold (a spend figure the ledger gave that is no whole number of micros, a limit past the
 * contract's bound). Only projects that have a Work task are named. A machine figure that cannot be held leaves EVERY
 * project alone, since the machine ceiling is part of each project's decision.
 * Left alone means: nothing starts there, nothing is stalled or resumed there, and what depends on it waits.
 */
export const closedProjects = (tasks: readonly Task[], facts: PlanFacts): ReadonlyMap<string, string> => {
  const { work } = facts;
  const machineBad = machineFault(facts);
  const closed = new Map<string, string>();
  for (const project of new Set(tasks.filter(isWorkTask).map(task => task.projectId))) {
    const limit = projectUsdPerDay(work, project);
    const own: readonly [string, number][] = [
      ['its spend limit', limit === undefined ? 0 : toMicros(limit)],
      ['what was spent today in it', facts.spent.byProjectMicros.get(project) ?? 0],
    ];
    const bad = machineBad ?? own.find(([, micros]) => !holdable(micros))?.[0];
    if (bad !== undefined) closed.set(project, `${bad} is not a figure the scheduler can hold`);
  }
  return closed;
};

/** A task's deadline as the instant the scheduler reads, or `null` (none set, or one that is no instant: it then fails nothing). */
export const deadlineOf = (task: WorkTask): Instant | null => {
  const due = InstantSchema.safeParse(task.work.deadline);
  return due.success ? due.data : null;
};

/** The scheduler's blocks of a task: its dependencies (open unless freed), and the world's open blocks. */
const blocksOf = (
  task: WorkTask,
  facts: PlanFacts,
  closed: ReadonlyMap<string, string>,
): ScheduleInput['cards'][number]['blocks'] => {
  const { index } = facts;
  const leftAlone = (project: string): boolean => closed.has(project);
  const dependencies = task.dependsOn.map(dependency => ({
    kind: kindOfUntil(dependency.until),
    // A task of another machine is no local task: its key can never be a local id, so the graph ignores it and it still holds.
    on: index.isLocal(dependency.task)
      ? dependency.task.id
      : `${dependency.task.machineId ?? ''}:${dependency.task.id}`,
    freedBy: freedEventOf(dependency.until, dependency.freedBy),
    // A dependency on a task of a project left alone waits, whatever kind of task it is: what its money says is unknown.
    open:
      dependencyStatus(dependency, index) !== 'freed' ||
      (index.isLocal(dependency.task) && leftAlone(index.get({ id: dependency.task.id })?.projectId ?? '')),
  }));
  const world = openNonCardBlocks(task).map(block => ({
    kind: block.kind,
    on: null,
    freedBy: block.freedBy,
    open: true,
  }));
  return [...dependencies, ...world];
};

/**
 * What the ferrets running NOW are held at against a spend limit. Usage prices a session only once it has stopped (one row per
 * stopped ferret), so what a running ferret has spent today is in nobody's figure: each distinct live ferret of the scope is
 * counted at `minCostUsd` until it stops and Usage prices it. It is the safe direction (a limit stops starting sooner, never later)
 * and it is read only where a limit applies. The sum stays within the one bound every money figure keeps.
 */
const liveMicros = (rows: readonly Holding[], work: WorkConfig): number =>
  Math.min(new Set(rows.map(row => row.ferret)).size * toMicros(work.minCostUsd), MAX_MICROS);

/**
 * What the live ferrets of a scope add to the spend figure: held at `minCostUsd` each, but ONLY in a plan a dispatcher acts on. A plan with
 * dispatch off is the plain reading of before dispatch existed: the recorded spend alone.
 */
const liveCost = (facts: PlanFacts, rows: readonly Holding[]): number =>
  facts.dispatching === true ? liveMicros(rows, facts.work) : 0;

const hasLimit = (work: WorkConfig, project: string): boolean =>
  projectUsdPerDay(work, project) !== undefined || work.capacity.machine.usdPerDay !== undefined;

/** The words a make or watch task nobody holds waits with: nothing here can start its rounds or timer yet. */
const WAITS_ON_LEAD =
  'its rounds or timer are the lead’s own: nothing starts it here yet, so it takes no place and the tasks behind it go on';

/**
 * The scheduler's input for these tasks, parsed once here. A refusal names what is wrong (a duplicate id, a running id
 * that is no task), so a tick can say why it did not plan rather than plan on a guess.
 */
export const toScheduleInput = (tasks: readonly Task[], facts: PlanFacts): Result<ScheduleInput, string> => {
  const { index, work } = facts;
  const closed = closedProjects(tasks, facts);
  const workTasks = tasks.filter(isWorkTask);
  // A parent counts only when it is THIS machine's task: the same id on another machine is a different task.
  const parents = new Set(
    workTasks.flatMap(task => (task.parent !== null && index.isLocal(task.parent) ? [task.parent.id] : [])),
  );
  const running: { card: TaskId; as: 'helper' | 'lead'; ferret: string }[] = [];
  // The ACTIVE make runs, by RUN: the ferrets a run has not launched yet are its weight less its ferrets that are live.
  const rounds: { card: TaskId; pending: number }[] = [];
  // A holding is placed in the project it works in (the round runner's, else its task's). Its task is a card when the board shows
  // that task in that project; otherwise (closed, archived, unmarked) the ferret still holds its slot there, as a stand-in card.
  const projectOf = new Map(workTasks.map(task => [task.id, task.projectId]));
  const strays = facts.holdings.filter(row => projectOf.get(row.task) !== row.project);
  const held = new Map<TaskId, Holding[]>();
  for (const row of facts.holdings.filter(each => projectOf.get(each.task) === each.project))
    held.set(row.task, [...(held.get(row.task) ?? []), row]);
  const cards = workTasks.map(task => {
    const leaf = !parents.has(task.id);
    const holders = held.get(task.id) ?? [];
    const kept = facts.keep?.has(task.id) === true;
    // A task kept stalled is read as parked: nothing assigns it, nothing is paused for it, and its emergency lifts nothing.
    const state = kept ? 'parked' : stateOfTask(task, holders.length > 0 || facts.going?.has(task.id) === true);
    // ONE RULE: every card a LIVE ferret works is listed, whatever its stage (work, stalled, failed, dropped, superseded, a spec, a
    // build), one entry per ferret. The scheduler counts the DISTINCT ferrets of each project and of the machine, so a ferret on
    // two cards is one slot, and the slot belongs to the ferret until it stops, never to the stage of its task. A round ferret is a
    // worker (a helper, weight one) on a leaf or a parent alike; only an assignee of a parent is a lead that may lend its slot.
    for (const holder of holders)
      running.push({ card: task.id, as: leaf || holder.round ? 'helper' : 'lead', ferret: holder.ferret });
    // A run's reservation is keyed by the RUN: what it has not launched yet, whoever holds its task and whatever its shape.
    const weight = facts.startFerrets?.get(task.id);
    if (weight !== undefined)
      rounds.push({
        card: task.id,
        pending: Math.max(0, weight - holders.filter(holder => holder.closed !== true).length),
      });
    const topic = effectiveTopicOf(task, index);
    return {
      id: task.id,
      parent: task.parent !== null && index.isLocal(task.parent) ? task.parent.id : null,
      project: task.projectId,
      priority: task.work.priority ?? null,
      emergency: !kept && !isFinished({ state }) && task.work.emergency === true,
      state,
      leaf,
      ...(topic === null ? {} : { topic: topicKey(topic) }),
      // The task's own fact: Part D's plan owns "an overdue row plans nothing" (never assigned, stalled or resumed) and names it in
      // `plan.failed`. The plan WRITES no fail: the deadline sweep owns that.
      deadline: deadlineOf(task),
      blocks: blocksOf(task, facts, closed),
      createdAt: task.createdAt,
      // A make or watch task nobody holds that is to be started by a helper: nothing here can act on that until the wave starter.
      ...(facts.dispatching === true &&
      leaf &&
      holders.length === 0 &&
      task.assignee === null &&
      isOrderedKind(task.work.kind)
        ? { waits: WAITS_ON_LEAD }
        : facts.cannotStart?.has(task.id) === true
          ? { waits: `it cannot be started: ${String(facts.cannotStart.get(task.id))}`, waitsCode: 'start' as const }
          : {}),
      ...(facts.units?.of.has(task.id) === true ? { unit: facts.units.of.get(task.id) as string } : {}),
      ...(facts.units?.order.has(task.id) === true ? { unitOrder: facts.units.order.get(task.id) as number } : {}),
      ...(facts.units?.carriers.has(task.id) === true ? { carrier: facts.units.carriers.get(task.id) as string } : {}),
      ...(hasLimit(work, task.projectId) && !closed.has(task.projectId)
        ? { costMicros: toMicros(work.minCostUsd) }
        : {}),
    };
  });
  const stand = (row: Holding): string => `held:${row.task}@${row.project}`;
  const standIns = [...new Map(strays.map(row => [stand(row), row])).values()].map(row => ({
    id: stand(row),
    parent: null,
    project: row.project,
    priority: null,
    emergency: false,
    // Its task is no card of this board in this project: it only holds a slot, and nothing is ever assigned to it.
    state: 'failed' as const,
    leaf: true,
    deadline: null,
    blocks: [],
    createdAt: STAND_IN_CREATED,
  }));
  for (const row of strays) running.push({ card: stand(row), as: 'helper', ferret: row.ferret });
  const projects = [...new Set([...cards, ...standIns].map(card => card.project))].sort();
  return parseScheduleInput({
    cards: [...cards, ...standIns],
    projects: Object.fromEntries(
      projects.map(project => {
        const limit = projectUsdPerDay(work, project);
        // A project left alone has no room (nothing is assigned there) and no figures the scheduler would have to hold.
        if (closed.has(project)) return [project, { maxRunning: 0 }];
        return [
          project,
          {
            maxRunning: projectMaxRunning(work, project),
            ...(limit === undefined
              ? {}
              : {
                  usdPerDayMicros: toMicros(limit),
                  spentMicrosToday:
                    (facts.spent.byProjectMicros.get(project) ?? 0) +
                    liveCost(
                      facts,
                      facts.holdings.filter(row => row.project === project),
                    ),
                  ...doubtOf(facts.spent.doubt?.projects.get(project)),
                }),
          },
        ];
      }),
    ),
    machine: {
      maxRunning: work.capacity.machine.maxRunning,
      ...(work.capacity.machine.usdPerDay === undefined || machineFault(facts) !== undefined
        ? {}
        : {
            usdPerDayMicros: toMicros(work.capacity.machine.usdPerDay),
            spentMicrosToday: (facts.spent.machineMicros ?? 0) + liveCost(facts, facts.holdings),
            ...doubtOf(facts.spent.doubt?.machine),
          }),
    },
    running,
    rounds,
    // Emergency preemption is the follow-up E6p: the plan the board applies pauses nothing, so no start counts on a place a pause would free.
    ...(facts.dispatching === true ? { preemption: false } : {}),
    ...(facts.units === undefined ? {} : { activeUnits: [...facts.units.active] }),
    notPreemptible: [...cards, ...standIns].filter(card => closed.has(card.project)).map(card => card.id),
  });
};
