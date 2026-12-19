/**
 * What a planning pass DOES to the board: the one seam between a tick and its preview. A tick's effects write through the store and
 * wake the board's readers; a preview's effects ({@link Recording}) keep each write in memory instead and answer later reads as if it
 * had been made. The pass itself (the deadline sweep, then the plan and its stalls and resumes) is the same code either way, so a
 * preview cannot say anything a tick would not do.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import type { BoardWrite, WriteGuard } from '../board/index.ts';

export interface Effects {
  /** One task's read-decide-write; `guard` is the board's change counter the decision stands on (a tick's store commits only while it holds). */
  readonly write: <T>(
    id: TaskId,
    decide: (current: Task | undefined) => Promise<BoardWrite<T>>,
    guard?: WriteGuard,
  ) => Promise<T>;
  /** Tells the board's readers these tasks changed (a wake-up, never the truth). */
  readonly changed: (tasks: readonly Task[]) => void;
  /** The rows as this pass sees them: what a read returned, with this pass's own writes already in. */
  readonly seen: (tasks: readonly Task[]) => readonly Task[];
}

/** The effects of a tick: the ports' own write and wake-up, and every read as it came. */
export const liveEffects = (ports: Pick<Effects, 'write' | 'changed'>): Effects => ({
  write: ports.write,
  changed: ports.changed,
  seen: tasks => tasks,
});

/**
 * The effects of a preview: a write is DECIDED from the row as the pass sees it (the last one this pass wrote, else the row it read)
 * and kept in memory, never sent to the store; nobody is woken; a later read sees the kept row in place of the stored one.
 */
export class Recording implements Effects {
  private readonly read = new Map<TaskId, Task>();
  private readonly wrote = new Map<TaskId, Task>();

  readonly seen = (tasks: readonly Task[]): readonly Task[] =>
    tasks.map(task => {
      if (!this.read.has(task.id)) this.read.set(task.id, task);
      return this.wrote.get(task.id) ?? task;
    });

  readonly write: Effects['write'] = async (id, decide, guard) => {
    const out = await decide(this.wrote.get(id) ?? this.read.get(id));
    if (out.task !== null) {
      this.wrote.set(id, out.task);
      guard?.committed?.((guard.revision ?? 0) + 1);
    }
    return out.result;
  };

  readonly changed = (): void => {};
}
