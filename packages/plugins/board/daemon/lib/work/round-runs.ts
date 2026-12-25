import type { TaskId } from '../../../contract/index.ts';

/**
 * Which tasks have a round run RIGHT NOW, as Loops last said (it knows; the Board is told the whole set, never a begin or an end, so a stop
 * by a money limit, a trip, a pass, a drop and a restart all leave it the same way). Kept in memory: it is a copy of Loops' own truth, rebuilt
 * within one tick of a boot, and with Loops off it stays empty, so a task is never Doing by guess.
 *
 * SETTLING: from a boot until Loops has said its first set (with Loops on), the Board does not know which tasks have a run. In that window it
 * judges nothing from the lack of one: no task is called orphaned for it, so a restart with a run under way raises no nudge and no item.
 */
export class RoundRuns {
  private tasks: ReadonlySet<TaskId> = new Set();
  private told = false;
  /** Every task a run was seen on since the boot: an ended run is gone from the set, but it did run. */
  private readonly seen = new Set<TaskId>();

  /** `loopsOn`: whether Loops is live (the board's own `rounds` port); without it the Board takes it as live. */
  constructor(private readonly loopsOn: () => boolean = () => true) {}

  /** Whether a run is on `id`: only while Loops is live (switched off, the set is no longer true, so nothing reads Doing by it). */
  has(id: TaskId): boolean {
    return this.loopsOn() && this.tasks.has(id);
  }

  /** Whether rounds can run at all now: Loops is live. */
  live(): boolean {
    return this.loopsOn();
  }

  /** Whether a run was on `id` at any time since the boot (a run that ended before it is not remembered here). */
  ran(id: TaskId): boolean {
    return this.seen.has(id);
  }

  /** True while Loops is live and has not yet said which runs there are since the boot. */
  settling(): boolean {
    return !this.told && this.loopsOn();
  }

  /** Replaces the set; the tasks whose standing changed (added or gone), so only those need their lane looked at again. */
  replace(next: readonly TaskId[]): readonly TaskId[] {
    const after = new Set(next);
    const changed = [...this.tasks, ...after].filter(id => this.tasks.has(id) !== after.has(id));
    this.tasks = after;
    for (const id of after) this.seen.add(id);
    this.told = true;
    return [...new Set(changed)];
  }
}
