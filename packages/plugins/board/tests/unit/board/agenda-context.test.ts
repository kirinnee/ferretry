import { describe, expect, test } from 'bun:test';
import { boardAgendaContext } from '../../../daemon/adapters/agenda-context.ts';

const make = () =>
  boardAgendaContext({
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
});
