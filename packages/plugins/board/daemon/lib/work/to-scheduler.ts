/**
 * From the stored tasks to what the scheduler reads (Work wiring E5). Pure: the caller hands over the tasks, the index
 * they sit in and the facts the board cannot see (live ferrets, round roles, open asks, the day's spend, the settings).
 *
 * Each rule has a reason:
 * - The STATE is derived from the stage, and never `blocked` (B1). A stored "blocked" would drift from the blocks; the
 *   scheduler reads the blocks themselves, so a task with an open block is simply never assigned.
 * - A FINISHED task passes `emergency: false` (B5): an emergency flag left on a done ancestor must not lift the tasks
 *   below it for ever.
 * - A DECISION block waits on `ask:<id>` when the owner's question is open (B7): two decisions with the same `on` and
 *   kind would otherwise collide, and one question that gates several tasks is ONE decision to rank.
 * - The TOPIC is the one stored on the top task (`effectiveTopicOf`); a child never carries its own.
 * - EVERY project gets a capacity (B13): its own entry, else the default. Nothing is "no entry".
 * - SPEND is read only where a limit is set. A scope with no `usdPerDay` is passed no limit and no spent figure, and a
 *   task's cost is the configured minimum only where a limit applies, so with nothing limited nothing ever stalls for money.
 */
import type { Result } from '@ferretry/std';
import {
  type Task,
  type TaskId,
  type WorkConfig,
  kindOfUntil,
  openNonCardBlocks,
  projectMaxRunning,
  projectUsdPerDay,
  topicKey,
} from '../../../contract/index.ts';
import { dependencyStatus, type BoardIndex, type LaneSets } from '../board/graph.ts';
import { freedEventOf } from './open.ts';
import { effectiveTopicOf } from './view-facts.ts';
import { isOwnerDecisionKind } from './blocks.ts';
import { parseScheduleInput, type ScheduleInput, type SchedulerState } from './types.ts';

/** Whole USD micros (1 USD = 1_000_000): every money figure past the config is an integer, so sums are exact. */
const toMicros = (usd: number): number => Math.round(usd * 1_000_000);

/** What was spent today, in USD MICROS, on the scopes a limit was set for (others are absent: they are never read). */
export interface SpentToday {
  readonly machineMicros: number | undefined;
  readonly byProjectMicros: ReadonlyMap<string, number>;
  /** The scopes a read was asked for and could not answer, each on its own; absent when every scope asked was read. */
  readonly unread?: { readonly machine: boolean; readonly projects: ReadonlySet<string> };
}

/** Every fact besides the tasks that the mapping reads. */
export interface PlanFacts {
  readonly index: BoardIndex;
  readonly laneSets: LaneSets;
  /** The ferrets that are not stopped. */
  readonly live: ReadonlySet<string>;
  /** How many ferrets the rounds of a task run right now (reviewers and fixer), by task id; absent is none. */
  readonly roles: ReadonlyMap<string, number>;
  /** The open ask of a task, by task id: what a decision block waits on. */
  readonly asks: ReadonlyMap<string, string>;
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

const FINISHED: readonly SchedulerState[] = ['done', 'superseded', 'dropped'];

/** The scheduler's blocks of a task: its dependencies (open unless freed), and the world's open blocks. */
const blocksOf = (task: WorkTask, facts: PlanFacts): ScheduleInput['cards'][number]['blocks'] => {
  const { index, laneSets } = facts;
  const dependencies = task.dependsOn.map(dependency => ({
    kind: kindOfUntil(dependency.until),
    // A task of another machine is no local task: its key can never be a local id, so the graph ignores it and it still holds.
    on: index.isLocal(dependency.task)
      ? dependency.task.id
      : `${dependency.task.machineId ?? ''}:${dependency.task.id}`,
    freedBy: freedEventOf(dependency.until, dependency.freedBy),
    open: dependencyStatus(dependency, index, laneSets) !== 'freed',
  }));
  const ask = facts.asks.get(task.id);
  const world = openNonCardBlocks(task).map(block => ({
    kind: block.kind,
    on: ask !== undefined && isOwnerDecisionKind(block.kind) ? `ask:${ask}` : null,
    freedBy: block.freedBy,
    open: true,
  }));
  return [...dependencies, ...world];
};

const hasLimit = (work: WorkConfig, project: string): boolean =>
  projectUsdPerDay(work, project) !== undefined || work.capacity.machine.usdPerDay !== undefined;

/**
 * The scheduler's input for these tasks, parsed once here. A refusal names what is wrong (a duplicate id, a running id
 * that is no task), so a tick can say why it did not plan rather than plan on a guess.
 */
export const toScheduleInput = (tasks: readonly Task[], facts: PlanFacts): Result<ScheduleInput, string> => {
  const { index, work } = facts;
  const workTasks = tasks.filter(isWorkTask);
  // A parent counts only when it is THIS machine's task: the same id on another machine is a different task.
  const parents = new Set(
    workTasks.flatMap(task => (task.parent !== null && index.isLocal(task.parent) ? [task.parent.id] : [])),
  );
  const running: { card: TaskId; as: 'helper' | 'lead'; ferrets: number; ferret: string }[] = [];
  const cards = workTasks.map(task => {
    const held = task.assignee !== null && facts.live.has(task.assignee);
    const state = stateOfTask(task, held);
    const leaf = !parents.has(task.id);
    // ONE RULE: every card a LIVE ferret is assigned is listed with that ferret's name, whatever its stage (work, stalled,
    // failed, dropped, superseded, a spec, a build). The scheduler counts FERRETS, not cards: a ferret on two cards is one
    // slot, and the slot belongs to the ferret until it stops, never to the stage of its task.
    if (held && task.assignee !== null) {
      running.push({
        card: task.id,
        as: leaf ? 'helper' : 'lead',
        ferrets: Math.max(1, facts.roles.get(task.id) ?? 1),
        ferret: task.assignee,
      });
    }
    const topic = effectiveTopicOf(task, index);
    return {
      id: task.id,
      parent: task.parent !== null && index.isLocal(task.parent) ? task.parent.id : null,
      project: task.projectId,
      priority: task.work.priority ?? null,
      emergency: !FINISHED.includes(state) && task.work.emergency === true,
      state,
      leaf,
      ...(topic === null ? {} : { topic: topicKey(topic) }),
      deadline: task.work.deadline ?? null,
      blocks: blocksOf(task, facts),
      createdAt: task.createdAt,
      ...(hasLimit(work, task.projectId) ? { costMicros: toMicros(work.minCostUsd) } : {}),
    };
  });
  const projects = [...new Set(cards.map(card => card.project))].sort();
  return parseScheduleInput({
    cards,
    projects: Object.fromEntries(
      projects.map(project => {
        const limit = projectUsdPerDay(work, project);
        return [
          project,
          {
            maxRunning: projectMaxRunning(work, project),
            ...(limit === undefined
              ? {}
              : { usdPerDayMicros: toMicros(limit), spentMicrosToday: facts.spent.byProjectMicros.get(project) ?? 0 }),
          },
        ];
      }),
    ),
    machine: {
      maxRunning: work.capacity.machine.maxRunning,
      ...(work.capacity.machine.usdPerDay === undefined
        ? {}
        : {
            usdPerDayMicros: toMicros(work.capacity.machine.usdPerDay),
            spentMicrosToday: facts.spent.machineMicros ?? 0,
          }),
    },
    running,
  });
};
