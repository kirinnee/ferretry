/**
 * WHO holds a slot, as ONE list (Work wiring E5). Every live ferret that works a task is one row `{ferret, task, project}`: the
 * task's assignee (a lead or a helper, whatever state its task is in) and each live ferret of a round the round runner reports
 * (the builder or fixer and the reviewers, on a leaf or a parent). The list is built once per tick from Board's ONE roster
 * snapshot, and everything that asks "is this task worked?" (the scheduler's occupancy, a stalled task's resume, the state a
 * task is read in) reads it, so two readings can never disagree.
 *
 * A ferret is ONE row per task: a ferret that is both a task's assignee and its round role counts as the role (a worker, never
 * a lead that lends its slot). The scheduler then counts the DISTINCT ferrets of each project and of the machine.
 */
import type { RoundRole, Task, TaskId } from '../../../contract/index.ts';
import { isWorkTask } from './to-scheduler.ts';

export interface Holding {
  readonly ferret: string;
  readonly task: TaskId;
  /** The project the ferret works in: its task's, or the one the round runner named. */
  readonly project: string;
  /** A round ferret (never a lead that may lend its slot), as opposed to a task's assignee. */
  readonly round: boolean;
  /** A ferret of a round that has closed: it holds its place, but it does not fill the run's reservation (E6h item 1). */
  readonly closed?: true;
}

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
    if (task.assignee !== null) add({ ferret: task.assignee, task: task.id, project: task.projectId, round: false });
  }
  return [...rows.values()];
}
