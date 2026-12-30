import { describe, expect, test } from 'bun:test';
import { boardAgendaContext } from '../../../daemon/adapters/agenda-context.ts';

const make = () =>
  boardAgendaContext({
    tasksOf: async ferret => (ferret === 'lead' ? ['F12', 'F13'] : []),
    focusOf: async ferret => (ferret === 'lead' ? { id: 'F12' as never } : null),
    projectOf: async ferret => (ferret === 'lead' ? 'garden' : 'unfiled'),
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

  test('the tasks of a ferret are the ids the store gives, and none for a ferret with no task', async () => {
    const { tasksOf } = make();
    expect(await tasksOf?.('lead')).toEqual(['F12', 'F13']);
    expect(await tasksOf?.('other')).toEqual([]);
  });

  test('the project of a ferret is the Board’s own answer, its board of work outside every project included', async () => {
    const { projectOf } = make();
    expect([await projectOf?.('lead'), await projectOf?.('other')]).toEqual(['garden', 'unfiled']);
  });
});
