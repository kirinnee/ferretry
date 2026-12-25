/**
 * The owner's open limit notices on Asks, for `BudgetServicePorts.notices`: listed by their `budget:` key (this plugin's own items only,
 * the store reads keys per raiser) and closed as `withdrawn` (the raiser takes it back: the owner's own answer or dismissal is another
 * state and is never listed). Asks that is not there lists nothing and closes nothing.
 */
import { AskIdSchema, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { BudgetServicePorts } from './service.ts';

type NoticesAsks = Pick<AsksApiV2, 'find' | 'show' | 'close'>;

const PAGE = 100;
const MAX_PAGES = 10;

export function budgetNoticesOnAsks(asks: () => NoticesAsks | undefined): NonNullable<BudgetServicePorts['notices']> {
  return {
    open: async () => {
      const api = asks();
      if (api === undefined) return [];
      const found: { ref: string; id: string }[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const answer = await api.find({
          keyPrefix: 'budget:',
          state: ['open'],
          limit: PAGE,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const row of answer.rows) {
          const full = await api.show(row.id);
          // A key that cannot be read is not closed: the item stays as it is.
          if (full?.raiseKey !== undefined) found.push({ ref: full.raiseKey, id: row.id });
        }
        if (answer.next === null) break;
        cursor = answer.next;
      }
      return found;
    },
    close: async id => {
      await asks()?.close(AskIdSchema.parse(id), { reason: 'withdrawn' }, { requestId: `usage.budget-closed:${id}` });
    },
  };
}
