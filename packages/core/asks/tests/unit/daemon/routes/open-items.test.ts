import { describe, expect, test } from 'bun:test';
import type { AskFindQuery, AskRow, Page } from '../../../../contract/v2/index.ts';
import { openItems } from '../../../../daemon/lib/routes/open-items.ts';

const FERRET = 'f-own';
const AT = '2026-12-28T20:00:00.000Z';
const row = (over: Partial<AskRow>): AskRow =>
  ({
    id: 'A1',
    title: 'The gate',
    raisedBy: 'agent',
    at: AT,
    type: 'agenda',
    state: 'open',
    waiting: 'owner',
    from: FERRET,
    ...over,
  }) as AskRow;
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

const all = async () => 'plain' as const;
/** The number alone. */
const counted = async (...of: Parameters<typeof openItems>) => {
  const { items: _items, ...count } = await openItems(...of);
  return count;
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
    expect(await counted(find, FERRET, all)).toEqual({ open: 4, putOff: 1 });
  });

  test('every page is read, and the open ones of that ferret alone are asked for', async () => {
    const { asked, find } = pages([row({}), row({})], [row({})], [row({ waiting: 'snoozed' })]);
    expect(await counted(find, FERRET, all)).toEqual({ open: 3, putOff: 1 });
    expect(asked).toEqual([
      { in: 'ferret:f-own', state: ['open'], sort: 'at', limit: 200 },
      { in: 'ferret:f-own', state: ['open'], sort: 'at', limit: 200, cursor: '1' },
      { in: 'ferret:f-own', state: ['open'], sort: 'at', limit: 200, cursor: '2' },
    ]);
  });

  test('the list holds what is counted and what only tells, as a ferret may read it: one it may not know of is nowhere, a Warden ask has no words', async () => {
    const { find } = pages([
      row({}),
      row({ id: 'A2', from: 'f-other' } as never),
      row({ id: 'A3', from: undefined, raisedBy: 'daemon', waiting: 'snoozed', snoozedUntil: AT } as never),
      row({ id: 'A4', type: 'notice', told: true } as never),
      row({ id: 'A5', title: 'Who did it' } as never),
      row({ id: 'A6', type: 'topic' } as never),
    ]);
    const found = await openItems(find, FERRET, async each =>
      each.from === 'f-other' ? 'omit' : each.id === 'A5' ? 'project' : 'plain',
    );
    expect(found).toMatchObject({ open: 2, putOff: 1 });
    expect(found.items.map(each => each.id) as string[]).toEqual(['A1', 'A3', 'A4', 'A5']);
    expect(found.items[1]).toEqual({
      id: 'A3',
      type: 'agenda',
      title: 'The gate',
      waiting: 'snoozed',
      snoozedUntil: AT,
      raisedBy: 'daemon',
      at: AT,
    } as never);
    expect(found.items[3]).toMatchObject({ type: 'notice' });
    expect(JSON.stringify(found)).not.toContain('Who did it');
  });
});
