import type { TaskId } from '../../../contract/index.ts';

/**
 * Which tasks have a round run RIGHT NOW, as Loops last said (it knows; the Board is told the whole set, never a begin or an end, so a stop
 * by a money limit, a trip, a pass, a drop and a restart all leave it the same way). Kept in memory: it is a copy of Loops' own truth, rebuilt
 * within one tick of a boot, and with Loops off it stays empty, so a task is never Doing by guess.
 */
export class RoundRuns {
  private tasks: ReadonlySet<TaskId> = new Set();

  has(id: TaskId): boolean {
    return this.tasks.has(id);
  }

  /** Replaces the set; the tasks whose standing changed (added or gone), so only those need their lane looked at again. */
  replace(next: readonly TaskId[]): readonly TaskId[] {
    const after = new Set(next);
    const changed = [...this.tasks, ...after].filter(id => this.tasks.has(id) !== after.has(id));
    this.tasks = after;
    return [...new Set(changed)];
  }
}
