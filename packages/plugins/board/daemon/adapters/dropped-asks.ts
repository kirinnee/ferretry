import { createHash } from 'node:crypto';
import { type AskRow, type AsksApiV2, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef, type Task, type TaskId } from '../../contract/index.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

/** The questions that wait for the owner's yes to one task: its plan and its design (`spec:F3:v1`, `design:F3:v2`). */
const YES_OF = ['spec', 'design'] as const;
const TASK_OF = /^(?:spec|design):([A-Za-z0-9]+):/u;
/** What the item keeps of the reason. */
const MAX_NOTE = 1_000;

/**
 * A dropped task asks for no yes any more. Its open questions are taken back, however it was dropped, and the item says why: its own
 * buttons could only answer "that spec version is not waiting for a yes any more", so nobody could get rid of it. An answer the owner
 * gives in the same moment wins, and the board then says that nothing was moved. A task that is brought back is asked about again.
 */
export class DroppedAsks {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'closeIfRevision'>,
    private readonly get: (id: TaskId) => Promise<Task | undefined>,
    private readonly warn: (message: string) => void,
  ) {}

  /** After a write of the task: nothing to do while it stands. It never rejects: the drop is written whatever happens here. */
  async over(task: Task): Promise<void> {
    if (task.dropped === null) return;
    const why = clipAtWord(`The task was dropped, so nothing is asked any more: ${task.dropped.reason}`, MAX_NOTE);
    try {
      for (const kind of YES_OF) for (const row of await this.open(`${kind}:${task.id}:`)) await this.end(row, why);
    } catch (error) {
      this.warn(`the questions about ${formatTaskRef(task)}, which was dropped, stay open: ${String(error)}`);
    }
  }

  /** Once after a start: a question that outlived its task (a stop between the two writes, or a build that never closed it) goes too. */
  async look(): Promise<void> {
    const tasks = new Set<TaskId>();
    for (const kind of YES_OF)
      for (const row of await this.open(`${kind}:`)) {
        const id = TASK_OF.exec(entryOfKey((await this.asks.show(row.id))?.raiseKey ?? ''))?.[1];
        if (id !== undefined) tasks.add(id as TaskId);
      }
    for (const id of tasks) {
      const task = await this.get(id);
      if (task !== undefined) await this.over(task);
    }
  }

  private async open(prefix: string): Promise<readonly AskRow[]> {
    return await allRows(this.asks, { keyPrefix: boardKeyOf(prefix), state: ['open'] });
  }

  private async end(row: AskRow, note: string): Promise<void> {
    const read = await this.asks.show(row.id);
    if (read === undefined) return;
    // `superseded` is the one reason whose words the page shows as the program's own.
    await this.asks.closeIfRevision(
      row.id,
      read.version,
      { reason: 'superseded', note },
      {
        requestId: `board.dropped.${createHash('sha256')
          .update(`${row.id}\u0000${String(read.version)}`)
          .digest('hex')
          .slice(0, 40)}`,
      },
    );
  }
}
