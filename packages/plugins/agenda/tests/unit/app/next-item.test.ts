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
    row(6, { type: 'permission', request: 'own' }),
    row(7),
  ];

  it('is the one after it that needs the owner, then from the top; never news or a parked one', () => {
    expect(nextItem(rows, 'A1', [], { all: true })?.id as string).toBe('A4');
    expect(nextItem(rows, 'A4', [], { all: true })?.id as string).toBe('A5');
    expect(nextItem(rows, 'A7', [], { all: true })?.id as string).toBe('A1');
    expect(nextItem([row(1), row(4)], 'A4', [], { all: true })?.id as string).toBe('A1');
    // A news item stands in no such list: the first one that needs him.
    expect(nextItem(rows, 'A2', [], { all: true })?.id as string).toBe('A1');
  });

  it('is never a Request: that is no agenda item, and stands on its own page', () => {
    // A5 is followed by A6, a command to allow.
    expect(nextItem(rows, 'A5', [], { all: true })?.id as string).toBe('A7');
    expect(nextItem([row(1), row(6, { type: 'permission', request: 'own' })], 'A1', [], { all: true })).toBeUndefined();
  });

  it('puts what was refused first, the newest refusal on top', () => {
    const refusals = [{ itemId: 'A4' }, { itemId: 'A7' }];
    expect(ids(refusedFirst([row(1), row(4), row(7)], refusals))).toEqual(['A7', 'A4', 'A1']);
    expect(nextItem(rows, 'A7', refusals, { all: true })?.id as string).toBe('A4');
  });
});

describe('the next item from a ferret’s chat', () => {
  // Two ferrets with items: A1 A3 A5 are ferret-1's, A2 A4 A6 ferret-2's.
  const both = [1, 2, 3, 4, 5, 6].map(n => row(n, { from: n % 2 === 1 ? 'ferret-1' : 'ferret-2' }));

  it('is of THIS ferret only, and never jumps to another one', () => {
    expect(nextItem(both, 'A1', [], 'ferret-1')?.id as string).toBe('A3');
    expect(nextItem(both, 'A3', [], 'ferret-1')?.id as string).toBe('A5');
    expect(nextItem(both, 'A5', [], 'ferret-1')?.id as string).toBe('A1');
    expect(nextItem(both, 'A2', [], 'ferret-2')?.id as string).toBe('A4');
  });

  it('is none when this ferret has nothing else, so the page goes back to its chat', () => {
    expect(
      nextItem([row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-2' })], 'A1', [], 'ferret-1'),
    ).toBeUndefined();
  });

  it('goes on across every ferret when opened from the Inbox or by Answer quickly', () => {
    expect(nextItem(both, 'A1', [], { all: true })?.id as string).toBe('A2');
    expect(nextItem(both, 'A6', [], { all: true })?.id as string).toBe('A1');
  });

  it('is never one that is with its ferret since a reply, although its buttons are still there', () => {
    const replied = both.map(each =>
      ['A2', 'A3'].includes(each.id)
        ? { ...each, reply: { ferret: each.from ?? '', state: 'awaiting' as const, at: '2026-12-25T10:00:00.000Z' } }
        : each,
    );
    expect(nextItem(replied, 'A1', [], { all: true })?.id as string).toBe('A4');
    expect(nextItem(replied, 'A1', [], 'ferret-1')?.id as string).toBe('A5');
  });

  it('keeps what was refused first, but only of this ferret', () => {
    // A4 is ferret-2's: only A5 comes first among ferret-1's A1 A3 A5, so after A3 (the last of the order) it is A5.
    expect(nextItem(both, 'A3', [{ itemId: 'A4' }, { itemId: 'A5' }], 'ferret-1')?.id as string).toBe('A5');
  });

  it('holds the chat it all began in for the third item too', () => {
    const second = searchForNext('?from=chat', 'ferret-1');
    expect(second).toBe('?from=chat&chat=ferret-1');
    // The second item may belong to another ferret by its address; the third still answers to the first chat.
    expect(chatOpenedFrom(searchForNext(second, 'ferret-2'), 'ferret-2')).toBe('ferret-1');
  });
});

describe('the address of the next item', () => {
  it('keeps the place and the chat it all began in, and not the last item', () => {
    expect(searchForNext('', 'ferret-1')).toBe('');
    expect(searchForNext('?place=topics&ask=A1', undefined)).toBe('?place=topics');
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

  it('holds the three read last: the one before, the one after and the next one that needs the owner', async () => {
    const c = client({
      'GET /v1/agenda/asks/:ask': full(9),
      'GET /v1/agenda/asks/:ask/:child': tabsPage([]),
    });
    for (const id of ['A1', 'A2', 'A3', 'A2', 'A4']) await readAhead(c, id, false);
    expect(['A1', 'A2', 'A3', 'A4'].filter(id => aheadOf(c, id).ask !== undefined)).toEqual(['A2', 'A3', 'A4']);
  });

  it('leaves what it could not read to the page', async () => {
    const c = client({});
    await readAhead(c, 'A9', true);
    expect(aheadOf(c, 'A9').ask).toBeUndefined();
    expect(aheadOf(c, 'A9').round).toBeUndefined();
  });
});
