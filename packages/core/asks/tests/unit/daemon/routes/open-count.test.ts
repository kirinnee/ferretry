import { describe, expect, test } from 'bun:test';
import type { AskFindQuery, AskRow, Page } from '../../../../contract/v2/index.ts';
import { openCount } from '../../../../daemon/lib/routes/open-count.ts';

const FERRET = 'f-own';
const row = (over: Partial<AskRow>): AskRow =>
  ({ type: 'agenda', state: 'open', waiting: 'owner', from: FERRET, ...over }) as AskRow;
/** The find of the store, one page after the other, and what it was asked. */
const pages = (...list: readonly (readonly AskRow[])[]) => {
  const asked: AskFindQuery[] = [];
  const find = async (query: AskFindQuery): Promise<Page<AskRow>> => {
    asked.push(query);
    const at = Number(query.cursor ?? '0');
    return { rows: list[at] ?? [], next: at + 1 < list.length ? String(at + 1) : null } as unknown as Page<AskRow>;
  };
  return { asked, find };
};

describe('the open items of a ferret, counted as the Agenda counts them', () => {
  test('an item, a request and a notice with a Got it count; a topic and a notice that only tells or waits on its ferret do not; the put off ones stand apart', async () => {
    const { find } = pages([
      row({}),
      row({ waiting: 'ferret' }),
      row({ type: 'permission' }),
      row({ type: 'notice' }),
      row({ type: 'notice', told: true }),
      row({ type: 'notice', waiting: 'ferret' }),
      row({ type: 'topic' }),
      row({ waiting: 'snoozed' }),
    ]);
    expect(await openCount(find, FERRET, false)).toEqual({ open: 4, putOff: 1 });
  });

  test('every page is read, and the open ones of that ferret alone are asked for', async () => {
    const { asked, find } = pages([row({}), row({})], [row({})], [row({ waiting: 'snoozed' })]);
    expect(await openCount(find, FERRET, false)).toEqual({ open: 3, putOff: 1 });
    expect(asked).toEqual([
      { in: 'ferret:f-own', state: ['open'], limit: 200 },
      { in: 'ferret:f-own', state: ['open'], limit: 200, cursor: '1' },
      { in: 'ferret:f-own', state: ['open'], limit: 200, cursor: '2' },
    ]);
  });

  test('a ferret or a lead is told of what this ferret raised alone, never that somebody else asks about it', async () => {
    const { find } = pages([row({}), row({ from: 'f-other' }), row({ from: undefined, waiting: 'snoozed' })]);
    expect(await openCount(find, FERRET, true)).toEqual({ open: 1, putOff: 0 });
  });
});
