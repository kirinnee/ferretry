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

/** What the question about the plan of a task that was put aside says. It is asked again by these words, so they are one constant. */
const PUT_ASIDE =
  'The task was put aside, so nothing is asked about its plan now. You are asked again when it is back at its plan.';

const unapproved = ({ work }: Task): boolean => work.spec !== undefined && work.spec.approved === undefined;

/** Which questions about a task can move nothing any more, and why; nothing while each can still be answered. */
const overOf = (task: Task): { readonly kinds: readonly ('spec' | 'design')[]; readonly why: string } | undefined => {
  if (task.dropped !== null)
    return {
      kinds: YES_OF,
      why: clipAtWord(`The task was dropped, so nothing is asked any more: ${task.dropped.reason}`, MAX_NOTE),
    };
  // A design's own question can be answered at every stage: only a plan's is over.
  if (!unapproved(task)) return undefined;
  // Its lead went on past the plan with no yes to it.
  if (rank(standsAt(task)) > rank('spec')) return { kinds: ['spec'], why: WENT_ON };
  return task.work.stage === 'parked' ? { kinds: ['spec'], why: PUT_ASIDE } : undefined;
};

/**
 * A dropped task asks for no yes any more. Its open questions are taken back, however it was dropped, and the item says why: its own
 * buttons could only answer "that spec version is not waiting for a yes any more", so nobody could get rid of it. An answer the owner
 * gives in the same moment wins, and the board then says that nothing was moved. A task that is brought back is asked about again.
 *
 * The same for the question about a plan its lead went past without the yes: the move takes it back itself, and this finds what it could not reach. And for the
 * plan of a task that was put aside: a yes to it moved nothing. It is asked about again when the task is back at its plan, whoever put it there.
 */
export class DroppedAsks {
  /** The tasks back at their plan that were looked at, by what stood then: each is looked at once. */
  private readonly back = new Map<TaskId, string>();

  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'closeIfRevision'>,
    private readonly get: (id: TaskId) => Promise<Task | undefined>,
    private readonly warn: (message: string) => void,
    private readonly plans?: {
      /** The tasks that stand at their plan. */
      readonly waiting: () => Promise<readonly Task[]>;
      /** Asks the owner about the plan that stands, unless it is asked already. */
      readonly ask: (id: TaskId) => Promise<unknown>;
    },
  ) {}

  /** After a write of the task: nothing to do while it stands. It never rejects: the drop is written whatever happens here. */
  async over(task: Task): Promise<void> {
    const over = overOf(task);
    if (over === undefined) return;
    try {
      for (const kind of over.kinds)
        for (const row of await this.open(`${kind}:${task.id}:`)) await this.end(row, task.id, kind);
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
    await this.askedAgain();
  }

  /** A plan whose question went with the parking of its task, and that stands at its plan again: the owner is asked about it once more. */
  private async askedAgain(): Promise<void> {
    if (this.plans === undefined) return;
    const waiting = (await this.plans.waiting()).filter(task => task.dropped === null && unapproved(task));
    const here = new Set(waiting.map(task => task.id));
    for (const id of this.back.keys()) if (!here.has(id)) this.back.delete(id);
    for (const { id, work } of waiting) {
      const stands = `v${String(work.spec?.version)}`;
      if (this.back.get(id) === stands) continue;
      const rows = await allRows(this.asks, {
        keyPrefix: boardKeyOf(`spec:${id}:${stands}`),
        state: ['open', 'answered', 'dismissed', 'archived'],
      });
      const newest = rows.toSorted((one, other) => Number(other.id.slice(1)) - Number(one.id.slice(1)))[0];
      if (newest !== undefined && newest.state !== 'open' && (await this.asks.show(newest.id))?.closeNote === PUT_ASIDE)
        await this.plans.ask(id);
      this.back.set(id, stands);
    }
  }

  private async open(prefix: string): Promise<readonly AskRow[]> {
    return await allRows(this.asks, { keyPrefix: boardKeyOf(prefix), state: ['open'] });
  }

  private async end(row: AskRow, id: TaskId, kind: 'spec' | 'design'): Promise<void> {
    const read = await this.asks.show(row.id);
    // The task once more, right before the close: one that went back to its plan meanwhile has a question that counts.
    const task = await this.get(id);
    const over = task === undefined ? undefined : overOf(task);
    if (read === undefined || over === undefined || !over.kinds.includes(kind)) return;
    // It is looked at anew when it is back at its plan, also when that is in this very moment.
    this.back.delete(id);
    // `superseded` is the one reason whose words the page shows as the program's own.
    await this.asks.closeIfRevision(
      row.id,
      read.version,
      { reason: 'superseded', note: over.why },
      {
        requestId: `board.dropped.${createHash('sha256')
          .update(`${row.id}\u0000${String(read.version)}`)
          .digest('hex')
          .slice(0, 40)}`,
      },
    );
  }
}
