/**
 * "NOBODY ELSE HAS LOOKED": THE QUESTION THE BOARD ASKS NO MORE (docs/board.md "A lead is held back by nothing"). Until 29 Dec 2026 a task no review
 * could run for, and one of the four nobody else had looked at, stayed at work until the owner accepted it on an item. A lead moves its task by itself
 * now, so nothing is raised here: what an older Board left open closes by itself, and a press or words that arrive before that are still taken.
 */
import { formatTaskRef, type Task, type TaskId, type WorkStageRequest } from '../../../contract/index.ts';
import { BoardError } from '../board/index.ts';

export const ACCEPT = 'accept';
export const LEAVE_OPEN = 'leave-open';
export const REVIEW_IT = 'review';

/** What an answer came to: applied, or a sentence for the owner (`gone`: the task moved on, asking again changes nothing). */
export type ItemApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

/** Where such a task ends: only a make task is built, anything else is done. */
export const endOf = (task: Pick<Task, 'work'>): 'built' | 'done' => (task.work.kind === 'make' ? 'built' : 'done');

/** Every item of this kind starts so: `no-review:<task>:v<plan version>:<reason>:<newest commit>`. */
const NO_REVIEW = 'no-review:';
const ENTRY = /^no-review:([A-Za-z0-9]+):v([0-9]+):[a-z-]+:[0-9a-z]+(?::[0-9]+)?$/u;

/** One such question, read back from its entry. */
export interface NoReviewCase {
  readonly id: TaskId;
  readonly version: number;
}
export const parseNoReviewEntry = (entry: string): NoReviewCase | undefined => {
  const [, id, version] = ENTRY.exec(entry) ?? [];
  return id === undefined ? undefined : { id: id as TaskId, version: Number(version) };
};

/**
 * How an entry's item stands. `answered`: the owner left it open or dismissed it, so this case is settled. `accepted`: they took it. `again`: it ended without
 * that (the board closed it, or he asked back), so the case may be asked once more.
 */
export type ItemState = 'none' | 'open' | 'answered' | 'again' | 'accepted';

/** An item that still waits; `close` takes it back, with the one sentence that says why. */
export interface OpenItem {
  readonly entry: string;
  readonly close: (why: string) => Promise<void>;
}

export interface NoReviewPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** The open items whose entry starts with `prefix`. */
  readonly openUnder: (prefix: string) => Promise<readonly OpenItem[]>;
  /** The stage move as the owner's act, once per request id. */
  readonly moveAsOwner: (id: TaskId, request: WorkStageRequest, requestId: string) => Promise<unknown>;
  /** One line to the task's lead; the same key is one line for ever. */
  readonly tell: (task: Task, text: string, key: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class NoReviewService {
  constructor(private readonly ports: NoReviewPorts) {}

  /** Every such item closes, unanswered: nothing waits for it any more. Never rejects. */
  async closeAll(): Promise<void> {
    try {
      for (const item of await this.ports.openUnder(NO_REVIEW))
        await item.close('The task’s own ferret moves it now, so this needs no answer any more.');
    } catch (error) {
      this.ports.warn(`the old questions about work nobody looked at stay open: ${said(error)}`);
    }
  }

  /** The owner pressed on one that was still open. `committed` says Asks has recorded it: only then is anything written. */
  async answered(asked: NoReviewCase, choice: string, answerId: string, committed: boolean): Promise<ItemApplied> {
    const task = await this.ports.get(asked.id);
    if (task === undefined || task.dropped !== null) return { refused: 'that task is gone', kind: 'gone' };
    const ref = formatTaskRef(task);
    if (choice !== ACCEPT) {
      const wants = choice === REVIEW_IT ? `wants somebody else to look at ${ref}` : `leaves ${ref} open for now`;
      if (committed) await this.ports.tell(task, `The owner ${wants}.`, `no-review-${answerId}`);
      return 'applied';
    }
    const waits = task.work.stage === 'work' && (task.work.spec?.version ?? 0) === asked.version;
    if (!waits && !(committed && task.work.stage === endOf(task)))
      return { refused: `${ref} has moved on (it is ${task.work.stage}), so nothing was accepted`, kind: 'gone' };
    if (!committed) return 'applied';
    try {
      if (waits)
        await this.ports.moveAsOwner(
          asked.id,
          { stage: endOf(task), reason: 'the owner accepted it without a review' },
          `board.no-review.${answerId}`,
        );
    } catch (error) {
      // The board's own no (something came in between) is said; anything else the feed tries again.
      if (!(error instanceof BoardError)) throw error;
      return { refused: error.message, kind: 'final' };
    }
    await this.ports.tell(task, `The owner accepted ${ref}: it is ${endOf(task)}.`, `no-review-${answerId}`);
    return 'applied';
  }

  /** The owner wrote something instead of pressing: his words reach the task's lead. */
  async wrote(id: TaskId, words: string, answerId: string): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.ports.tell(task, `The owner wrote about ${formatTaskRef(task)}: ${words}`, `no-review-${answerId}`);
  }
}
