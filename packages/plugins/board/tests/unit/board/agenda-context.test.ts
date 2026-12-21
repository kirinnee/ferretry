import { describe, expect, test } from 'bun:test';
import { boardAgendaContext } from '../../../daemon/adapters/agenda-context.ts';

const make = () =>
  boardAgendaContext({
    focusOf: async ferret => (ferret === 'lead' ? { id: 'F12' as never } : null),
  });

describe('M3 Board’s agenda.context provider', () => {
  test('focusOf is the card the ferret works on, or null', async () => {
    expect(await make().focusOf('lead')).toEqual({ id: 'F12' });
    expect(await make().focusOf('other')).toBeNull();
  });
});
