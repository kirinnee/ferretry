import { createHash } from 'node:crypto';
import {
  ASK_STATES,
  type AsksApiV2,
  AskIdSchema,
  clipAtWord,
  NOTICE_TITLE_LENGTH,
} from '@ferretry/core-asks/contract/v2';
import type { Task } from '../../contract/index.ts';
import { type ItemState, LEAVE_OPEN, type OpenItem, REVIEW_IT } from '../lib/work/no-review-service.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

/** One press of the item, and what it does in a few words. */
interface Press {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
}

/** An item about work nobody else has looked at: what it says, and its presses (with one alone it is a plain Got it). */
export interface UnreviewedItem {
  readonly task: Pick<Task, 'id' | 'title'>;
  /** The topic it is raised on (an ask id); none while topics are off. */
  readonly topic: string | undefined;
  /** What the item is about, before the task's own title: "Small change done". */
  readonly about: string;
  readonly premise: string;
  readonly context: string;
  readonly whereWeAre: string;
  readonly presses: readonly Press[];
  /** The id of the press that is recommended, and why. */
  readonly recommended: string;
  readonly why: string;
  readonly after: string;
}

/**
 * THE ONE KIND OF ITEM the Board raises about work nobody else has looked at (docs/board.md "Nobody else has looked"): one item per
 * entry, found again by its raise key, so a retry, a replay or a restart never makes a second. The answer reaches the board through
 * the committed-answer feed like a spec's.
 */
export class UnreviewedAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>) {}

  /** Raises the entry's item, or finds it. Rejects when it could not be raised: the caller must not say the owner has it. */
  async raise(entry: string, item: UnreviewedItem): Promise<void> {
    if (this.asks.raiseAgenda === undefined) throw new Error('this build has no agenda to raise it on');
    const key = boardKeyOf(entry);
    const options = item.presses.map(press => ({ ...press }));
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `${item.about}: ${clipAtWord(item.task.title, NOTICE_TITLE_LENGTH - item.about.length - 2)}`,
          ...(item.topic === undefined ? {} : { topic: AskIdSchema.parse(item.topic) }),
          premise: item.premise,
          context: item.context,
          whereWeAre: item.whereWeAre,
          rounds: [
            {
              action:
                options.length < 2
                  ? { type: 'got-it' }
                  : { type: 'choice', options, recommended: item.recommended, why: item.why },
              after: item.after,
            },
          ],
          links: { tasks: [item.task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: `board.unreviewed.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`, raiseKey: key },
    );
  }

  /** How the entry's item stands ({@link ItemState}); `none` when it was never raised. */
  async state(entry: string): Promise<ItemState> {
    // Every state: a Find names only the open ones unless it is asked for the others.
    const [row] = (await this.asks.find({ key: boardKeyOf(entry), state: [...ASK_STATES], limit: 1 })).rows;
    if (row === undefined) return 'none';
    if (row.state === 'open') return 'open';
    const full = await this.asks.show(row.id);
    const answer = full?.answer as { readonly effect?: unknown; readonly choice?: unknown } | undefined;
    // "Have it reviewed" settles the case too: its ferret has the next step, and the same work is not asked about twice.
    const settled =
      full?.closeReason === 'dismissed' ||
      answer?.effect === 'dismiss' ||
      answer?.choice === LEAVE_OPEN ||
      answer?.choice === REVIEW_IT;
    return settled ? 'answered' : 'again';
  }

  /** Whether an item whose entry starts with `prefix`, and that `counts`, was raised at or after `since` (an instant), whatever became of it. */
  async raisedSince(prefix: string, since: string, counts: (entry: string) => boolean): Promise<boolean> {
    const from = Date.parse(since);
    for (const row of await allRows(this.asks, { keyPrefix: boardKeyOf(prefix), state: [...ASK_STATES] })) {
      if (Date.parse(row.at) < from) continue;
      const entry = entryOfKey((await this.asks.show(row.id))?.raiseKey ?? '');
      if (entry.startsWith(prefix) && counts(entry)) return true;
    }
    return false;
  }

  /** The open items whose entry starts with `prefix`, each with its close. */
  async openUnder(prefix: string): Promise<readonly OpenItem[]> {
    const open: OpenItem[] = [];
    for (const row of await allRows(this.asks, { keyPrefix: boardKeyOf(prefix), state: ['open'] })) {
      const entry = entryOfKey((await this.asks.show(row.id))?.raiseKey ?? '');
      if (entry.startsWith(prefix))
        open.push({
          entry,
          close: async why =>
            await this.asks.close(
              row.id,
              { reason: 'withdrawn', note: why },
              { requestId: `board.unreviewed-close.${row.id}` },
            ),
        });
    }
    return open;
  }
}
