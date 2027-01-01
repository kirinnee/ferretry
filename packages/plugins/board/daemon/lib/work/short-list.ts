import type { TaskId } from '../../../contract/index.ts';

/**
 * THE TASKS SOMETHING HAPPENED TO, for a look on the Board's clock. A look reads a task, and what it reads is older than what happens meanwhile: what it
 * settles is over only when nothing was noted of the task since the look took it up. Else a finish that lands during that read would be lost until the
 * next start, for it is noted once.
 */
export class ShortList {
  private readonly noted = new Map<TaskId, number>();
  private count = 0;

  /** Something happened to this task just now. */
  note(id: TaskId): void {
    this.count += 1;
    this.noted.set(id, this.count);
  }

  /** What is to be looked at now, each with what ends it: called when the look has settled it. */
  taken(): readonly { readonly id: TaskId; readonly settled: () => void }[] {
    return [...this.noted].map(([id, at]) => ({
      id,
      settled: () => {
        if (this.noted.get(id) === at) this.noted.delete(id);
      },
    }));
  }
}
