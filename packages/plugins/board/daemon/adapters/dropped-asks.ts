import { createHash } from 'node:crypto';
import { type AskRow, type AsksApiV2, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef, type Task, type TaskId } from '../../contract/index.ts';
import { WENT_ON } from '../lib/work/spec-rules.ts';
import { rank, standsAt } from '../lib/work/step-back.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

/** The questions that wait for the owner's yes to one task: its plan and its design (`spec:F3:v1`, `design:F3:v2`). */
const YES_OF = ['spec', 'design'] as const;
const TASK_OF = /^(?:spec|design):([A-Za-z0-9]+):/u;
/** What the item keeps of the reason. */
const MAX_NOTE = 1_000;

/** Whether its lead went on past a plan the owner has not said yes to: the question about that plan can move nothing any more. */
const wentOn = (task: Task): boolean =>
  task.work.spec !== undefined && task.work.spec.approved === undefined && rank(standsAt(task)) > rank('spec');

/**
 * A dropped task asks for no yes any more. Its open questions are taken back, however it was dropped, and the item says why: its own
 * buttons could only answer "that spec version is not waiting for a yes any more", so nobody could get rid of it. An answer the owner
 * gives in the same moment wins, and the board then says that nothing was moved. A task that is brought back is asked about again.
 *
 * The same for the question about a plan its lead went past without the yes: the move takes it back itself, and this finds what it could not reach.
 */
export class DroppedAsks {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'closeIfRevision'>,
    private readonly get: (id: TaskId) => Promise<Task | undefined>,
    private readonly warn: (message: string) => void,
  ) {}

  /** After a write of the task: nothing to do while it stands. It never rejects: the drop is written whatever happens here. */
  async over(task: Task): Promise<void> {
    const on = task.dropped === null;
    if (on && !wentOn(task)) return;
    const why =
      task.dropped === null
        ? WENT_ON
        : clipAtWord(`The task was dropped, so nothing is asked any more: ${task.dropped.reason}`, MAX_NOTE);
    try {
      // A design's own question can be answered at every stage: only a plan's is over.
      for (const kind of on ? (['spec'] as const) : YES_OF)
        for (const row of await this.open(`${kind}:${task.id}:`)) await this.end(row, why);
    } catch (error) {
      this.warn(`the questions about ${formatTaskRef(task)}, which is over, stay open: ${String(error)}`);
    }
  }

  /** After a start and on the Board's clock: a question that outlived its task (Asks was away, or a stop came between the two writes) goes too. Never rejects. */
  async look(): Promise<void> {
    try {
      await this.all();
    } catch (error) {
      this.warn(`the questions nobody can answer any more were not looked at: ${String(error)}`);
    }
  }

  private async all(): Promise<void> {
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
