import { describe, expect, test } from 'bun:test';
import type { AgendaRead, AskRow, TopicRead } from '@ferretry/core-asks/contract/v2';
import { AsksTopics, MAX_OPEN_AGENDAS } from '../../daemon/adapters/topics-asks.ts';

const row = (id: string, over: Partial<AskRow> = {}): AskRow =>
  ({
    id,
    ref: `^${id}`,
    type: 'agenda',
    state: 'open',
    title: id,
    urgency: 1,
    waiting: 'owner',
    about: { kind: 'machine' },
    raisedBy: 'agent',
    at: '2026-12-18T00:00:00.000Z',
    ...over,
  }) as never;
const agenda = (id: string, tasks: string[]): AgendaRead =>
  ({ id, topic: 'A1', agenda: { title: `T ${id}`, links: { tasks } } }) as never;
const topic = { id: 'A1', topic: { title: 'T' } } as unknown as TopicRead;

const adapter = (
  over: { rows?: AskRow[]; pages?: AskRow[][]; agendas?: Record<string, AgendaRead>; none?: boolean } = {},
) => {
  const queries: unknown[] = [];
  const pages = over.pages ?? [over.rows ?? []];
  const asks = {
    find: async (query: unknown) => {
      queries.push(query);
      const at = queries.length - 1;
      return {
        v: 1,
        entity: 'ask',
        rows: pages[at] ?? [],
        next: at + 1 < pages.length ? `c${at}` : null,
        version: 1,
        indexedAt: '',
      };
    },
    ...(over.none === true
      ? {}
      : {
          readTopic: async (id: string) => (id === 'A1' ? topic : undefined),
          readAgenda: async (id: string) => over.agendas?.[id],
        }),
  };
  return { topics: new AsksTopics(asks as never), queries };
};

describe('Asks’ topics as the board reads them', () => {
  test('a topic and an agenda are read by id; an id that is no ask, or no such object, is nothing', async () => {
    const { topics } = adapter({ agendas: { A5: agenda('A5', ['F1']) } });
    expect(await topics.topic('A1')).toBe(topic);
    expect(await topics.topic('A2')).toBeUndefined();
    expect(await topics.topic('nonsense')).toBeUndefined();
    expect(String((await topics.agenda('A5'))?.id)).toBe('A5');
    expect(await topics.agenda('x')).toBeUndefined();
  });

  test('a build of Asks with no topics answers nothing and says it is not available', async () => {
    const { topics } = adapter({ none: true });
    expect(topics.available).toBe(false);
    expect(await topics.topic('A1')).toBeUndefined();
    expect(await topics.agenda('A5')).toBeUndefined();
    expect(adapter().topics.available).toBe(true);
  });

  test('the open agendas are the ones waiting on the owner, with the tasks each names, every page read', async () => {
    const { topics, queries } = adapter({
      pages: [
        [row('A5'), row('A6', { waiting: 'snoozed' })],
        [row('A7'), row('A8', { waiting: 'ferret' }), row('A9')],
      ],
      agendas: { A5: agenda('A5', ['F1', 'F2']), A7: agenda('A7', []) },
    });
    expect(await topics.openAgendas()).toEqual([
      { id: 'A5', title: 'T A5', topic: 'A1', urgency: 1, at: '2026-12-18T00:00:00.000Z', tasks: ['F1', 'F2'] },
      { id: 'A7', title: 'T A7', topic: 'A1', urgency: 1, at: '2026-12-18T00:00:00.000Z', tasks: [] },
    ]);
    expect(queries[0]).toMatchObject({ type: ['agenda'], state: ['open'] });
    expect(queries).toHaveLength(2);
  });

  test('is bounded: no more than the most the owner could be reading', async () => {
    const many = Array.from({ length: MAX_OPEN_AGENDAS + 5 }, (_, i) => row(`A${i + 1}`));
    const agendas = Object.fromEntries(many.map(each => [each.id, agenda(each.id, [])]));
    expect(await adapter({ rows: many, agendas }).topics.openAgendas()).toHaveLength(MAX_OPEN_AGENDAS);
  });
});
