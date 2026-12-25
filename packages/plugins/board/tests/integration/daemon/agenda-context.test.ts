import { describe, expect, test } from 'bun:test';
import { boardAgendaContext } from '../../../daemon/adapters/agenda-context.ts';

/** 120 cards of `lead`, given 50 at a time by id as the store does. */
const CARDS = Array.from({ length: 120 }, (_, at) => `F${String(100 + at)}`);
const make = (asked: string[] = []) =>
  boardAgendaContext({
    cardsOf: async (ferrets, page) => {
      asked.push(`${ferrets.join()} after ${page.after ?? 'none'}`);
      const from = page.after === undefined ? 0 : CARDS.indexOf(page.after) + 1;
      const cards = ferrets.includes('lead') ? CARDS.slice(from, from + page.limit) : [];
      const more = from + page.limit < CARDS.length && cards.length > 0;
      return { cards: cards.map(id => ({ id })), next: more ? (cards.at(-1) ?? null) : null } as never;
    },
    focusOf: async ferret => (ferret === 'lead' ? { id: 'F12' as never } : null),
    task: async id =>
      id === 'F12'
        ? { owner: 'lead', assignee: 'helper' }
        : id === 'F13'
          ? { owner: 'lead', assignee: null }
          : undefined,
  });

describe('M3 Board’s agenda.context provider', () => {
  test('focusOf is the card the ferret works on, or null', async () => {
    expect(await make().focusOf('lead')).toEqual({ id: 'F12' });
    expect(await make().focusOf('other')).toBeNull();
  });

  test('the ferrets of a task are the one that holds it and the one that works on it; none for a task that is gone', async () => {
    const { ferretsOf } = make();
    expect(await ferretsOf?.('F12')).toEqual(['lead', 'helper']);
    expect(await ferretsOf?.('F13')).toEqual(['lead']);
    expect(await ferretsOf?.('F14')).toEqual([]);
  });

  test('the tasks of a ferret are all it holds or works on, read page by page to the end', async () => {
    const asked: string[] = [];
    const { tasksOf } = make(asked);
    expect(await tasksOf?.('lead')).toEqual(CARDS);
    expect(asked).toEqual(['lead after none', 'lead after F149', 'lead after F199']);
    expect(await tasksOf?.('other')).toEqual([]);
  });
});
