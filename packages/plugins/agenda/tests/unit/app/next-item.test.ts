/** Which item stands there after a press, what its address keeps, and what was read of it before the press. */
import { describe, expect, it } from 'bun:test';
import { chatOpenedFrom, searchForNext } from '../../../app/lib/agenda-links.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { nextItem } from '../../../app/lib/next-item.ts';
import { aheadOf, readAhead } from '../../../app/lib/read-ahead.ts';
import { refusedFirst } from '../../../app/lib/refused-first.ts';
import { full, row, tabsPage } from '../../support/app/ask-world.ts';

const ids = (rows: readonly { id: string }[]) => rows.map(each => each.id as string);

describe('the next item', () => {
  const rows = [
    row(1),
    row(2, { type: 'notice' }),
    row(3, { waiting: 'snoozed' }),
    row(4),
    row(5, { urgency: 3 }),
    row(6, { type: 'input' }),
    row(7),
  ];

  it('is the one after it that needs the owner, then from the top, then the Requests; never news, a parked one or a secure entry', () => {
    expect(nextItem(rows, 'A1', 'inbox')?.id as string).toBe('A4');
    expect(nextItem(rows, 'A7', 'inbox')?.id as string).toBe('A5');
    expect(nextItem([row(1), row(4)], 'A4', 'inbox')?.id as string).toBe('A1');
    // A news item stands in no such list: the first one that needs him.
    expect(nextItem(rows, 'A2', 'inbox')?.id as string).toBe('A1');
    expect(nextItem([row(1), row(6, { type: 'input' })], 'A1', 'inbox')).toBeUndefined();
  });

  it('starts with the Requests in Requests', () => {
    expect(nextItem([...rows, row(8, { urgency: 3 })], 'A5', 'requests')?.id as string).toBe('A8');
    expect(nextItem(rows, 'A5', 'requests')?.id as string).toBe('A1');
  });

  it('puts what was refused first, the newest refusal on top', () => {
    const refusals = [{ itemId: 'A4' }, { itemId: 'A7' }];
    expect(ids(refusedFirst([row(1), row(4), row(7)], refusals))).toEqual(['A7', 'A4', 'A1']);
    expect(nextItem(rows, 'A7', 'inbox', refusals)?.id as string).toBe('A4');
  });
});

describe('the address of the next item', () => {
  it('keeps the place and the chat it all began in, and not the last item', () => {
    expect(searchForNext('', 'ferret-1')).toBe('');
    expect(searchForNext('?place=requests&ask=A1', undefined)).toBe('?place=requests');
    expect(searchForNext('?from=chat', 'ferret-1')).toBe('?from=chat&chat=ferret-1');
    expect(searchForNext('?from=chat&chat=ferret-1', 'ferret-2')).toBe('?from=chat&chat=ferret-1');
    expect(chatOpenedFrom('?from=chat&chat=ferret-1', 'ferret-2')).toBe('ferret-1');
    expect(chatOpenedFrom('?place=inbox', 'ferret-2')).toBeUndefined();
  });
});

const ROUND = {
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  action: { type: 'got-it' },
  agenda: { premise: 'p', context: '', whereWeAre: '', links: {}, rounds: [{ action: { type: 'got-it' } }] },
};

describe('reading ahead', () => {
  const client = (answers: Record<string, unknown>) =>
    ({
      call: async (route: string) => {
        if (route in answers) return answers[route];
        throw new Error('no');
      },
    }) as unknown as AgendaCall;

  it('holds the item and its round for the page that opens on it, and nothing for another item', async () => {
    const c = client({
      'GET /v1/agenda/asks/:ask': full(9, { type: 'agenda' }),
      'GET /v1/agenda/asks/:ask/:child': tabsPage([]),
      'GET /v1/agendas/:id': ROUND,
    });
    expect(aheadOf(c, 'A9')).toEqual({});
    await readAhead(c, 'A9', true);
    expect(aheadOf(c, 'A9').ask?.id as string).toBe('A9');
    expect(aheadOf(c, 'A9').tabs).toEqual([]);
    expect(aheadOf(c, 'A9').round?.etag).toBe('etag-1');
    expect(aheadOf(c, 'A1')).toEqual({});
  });

  it('leaves what it could not read to the page', async () => {
    const c = client({});
    await readAhead(c, 'A9', true);
    expect(aheadOf(c, 'A9').ask).toBeUndefined();
    expect(aheadOf(c, 'A9').round).toBeUndefined();
  });
});
