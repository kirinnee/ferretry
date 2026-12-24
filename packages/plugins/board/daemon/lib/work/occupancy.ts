/**
 * WHO holds a slot, as ONE list (Work wiring E5). Every live ferret that works a task is one row `{ferret, task, project}`: the
 * task's assignee (a lead or a helper, whatever state its task is in) and each live ferret of a round the round runner reports
 * (the builder or fixer and the reviewers, on a leaf or a parent). The list is built once per tick from Board's ONE roster
 * snapshot, and everything that asks "is this task worked?" (the scheduler's occupancy, a stalled task's resume, the state a
 * task is read in) reads it, so two readings can never disagree.
 *
 * A ferret is ONE row per task: a ferret that is both a task's assignee and its round role counts as the role (a worker, never
 * a lead that lends its slot). The scheduler then counts the DISTINCT ferrets of each project and of the machine.
 *
 * It is the ONE list of who is busy, for the capacity count AND the unit steps (W1): an assignee, a live round role and every OPEN
 * start, continue or lead intent are each a row, so a helper launched but not yet assigned, a carrier a hand-over is on its way to and a
 * unit that is being started all show up here, the moment their intent is committed, and nowhere else.
 */
import type { RoundRole, Task, TaskId } from '../../../contract/index.ts';
import { isOpen } from './intent.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

export interface Holding {
  readonly ferret: string;
  readonly task: TaskId;
  /** The project the ferret works in: its task's, or the one the round runner named. */
  readonly project: string;
  /** A round ferret (never a lead that may lend its slot), as opposed to a task's assignee. */
  readonly round: boolean;
  /** A ferret of a round that has closed: it holds its place, but it does not fill the run's reservation (E6h item 1). */
  readonly closed?: true;
  /**
   * An assignee whose task is built, proven, done or superseded (and not proving) or was dropped: it holds its place, but it is IDLE, so the
   * unit's next step may be handed to it. A round role, an assignee of anything else and an intent are never idle.
   */
  readonly idle?: true;
  /** The row is an open intent's, not a live ferret's: a start is held by its key (the helper has no assignment yet), a hand-over by its carrier. */
  readonly intent?: true;
}

/** The stages at which a task's builder is done with it. */
const FINISHED_BUILDING: ReadonlySet<string> = new Set(['built', 'proven', 'done', 'superseded']);

/** The stage a task stands at for the scheduler: a stalled task stands where it resumes to. */
const stageOf = (task: WorkTask): string =>
  task.work.stage === 'stalled' ? (task.work.resumeTo ?? 'stalled') : task.work.stage;

export const idleHolder = (task: WorkTask): boolean =>
  task.dropped !== null || (FINISHED_BUILDING.has(stageOf(task)) && task.work.proof === undefined);

/** The ferrets that cannot take another step: every holder that is not idle. */
export const busyFerretsOf = (holdings: readonly Holding[]): ReadonlySet<string> =>
  new Set(holdings.filter(row => row.idle !== true).map(row => row.ferret));

export function occupancyOf(
  tasks: readonly Task[],
  rounds: readonly RoundRole[],
  live: ReadonlySet<string>,
): readonly Holding[] {
  const rows = new Map<string, Holding>();
  const add = (row: Holding): void => {
    const key = `${row.ferret}\u0000${row.task}\u0000${row.project}`;
    if (live.has(row.ferret) && !rows.has(key)) rows.set(key, row);
  };
  // Rounds first: a ferret named by both is the worker.
  for (const role of rounds)
    add({
      ferret: role.ferret,
      task: role.task,
      project: role.project,
      round: true,
      ...(role.open === false ? { closed: true as const } : {}),
    });
  for (const task of tasks.filter(isWorkTask)) {
    if (task.assignee !== null)
      add({
        ferret: task.assignee,
        task: task.id,
        project: task.projectId,
        round: false,
        ...(idleHolder(task) ? { idle: true as const } : {}),
      });
  }
  // An OPEN intent holds its place whether or not its ferret is live: a start by its key (the helper it will assign is not one yet), a
  // hand-over by its carrier, a lead hand-over by the lead. A stop holds nothing: what it stops is held by the failed task's assignee.
  for (const task of tasks.filter(isWorkTask)) {
    const intent = task.work.intent;
    if (!isOpen(intent) || intent.kind === 'stop') continue;
    const ferret = intent.kind === 'start' || intent.kind === 'rounds' ? intent.key : intent.ferret;
    if (ferret === undefined) continue;
    const key = `${ferret}\u0000${task.id}\u0000${task.projectId}`;
    if (!rows.has(key)) rows.set(key, { ferret, task: task.id, project: task.projectId, round: false, intent: true });
  }
  return [...rows.values()];
}
