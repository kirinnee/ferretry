import { ASK_STATES, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { ACCEPT, type ItemState, LEAVE_OPEN, type OpenItem, REVIEW_IT } from '../lib/work/no-review-service.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

/**
 * THE ITEMS THE BOARD RAISED ABOUT WORK NOBODY ELSE HAS LOOKED AT, and about results, before it stopped raising any (docs/board.md 'The program raises
 * nothing by itself'): found by their raise keys, so that what the owner answered on one still counts and nothing is said again beside it.
 */
export class UnreviewedAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'close'>) {}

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
    if (settled) return 'answered';
    return answer?.choice === ACCEPT ? 'accepted' : 'again';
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
