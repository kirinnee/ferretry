import { describe, expect, test } from 'bun:test';
import { splitAgendaTitle } from '../../../contract/index.ts';
import { ClientTopicsGateway } from '../../../cli/lib/topics-gateway.ts';

const client = (answers: Record<string, unknown>) => {
  const calls: { route: string; request: unknown }[] = [];
  return {
    calls,
    client: {
      call: async (route: string, request?: unknown) => {
        calls.push({ route, request });
        return answers[route];
      },
    } as never,
  };
};

describe('the topic routes as the CLI speaks them', () => {
  test('the board’s three: read, move, decisions, each parsed', async () => {
    const tree = {
      topic: { id: 'A1', title: 'T', state: 'open' },
      top: [],
      tasks: [],
      lanes: {},
      counts: { total: 0, open: 0, closed: 0 },
      todo: [],
      truncated: false,
    };
    const world = client({
      'GET /v1/board/topics/:ask': tree,
      'POST /v1/board/topics/:ask/move': { from: 'A1', to: 'A2', moved: ['F1'], already: [] },
      'GET /v1/board/work/decisions': { decisions: [] },
    });
    const gateway = new ClientTopicsGateway(world.client);
    expect((await gateway.tree('A1')).topic.title).toBe('T');
    expect((await gateway.move('A1', { to: 'A2', tasks: ['F1'] })).moved).toEqual(['F1']);
    await gateway.decisions();
    await gateway.decisions('A1');
    expect(world.calls.map(call => call.route)).toEqual([
      'GET /v1/board/topics/:ask',
      'POST /v1/board/topics/:ask/move',
      'GET /v1/board/work/decisions',
      'GET /v1/board/work/decisions',
    ]);
    expect(world.calls[1]!.request).toEqual({ params: { ask: 'A1' }, body: { to: 'A2', tasks: ['F1'] } });
    expect(world.calls[2]!.request).toEqual({});
    expect(world.calls[3]!.request).toEqual({ query: { topic: 'A1' } });
  });

  test('Asks’ own: a topic’s words, its open agendas’ titles, and the raise with one request id', async () => {
    const world = client({
      'GET /v1/topics/:id': { etag: 'A1.v1', topic: { title: 'T', premise: 'P', context: '', tabs: [] } },
      'GET /v1/agendas': { agendas: [{ title: splitAgendaTitle('T', 'U'), id: 'A5' }] },
      'POST /v1/agendas': { id: 'A6', etag: 'A6.v1' },
    });
    const gateway = new ClientTopicsGateway(world.client);
    expect(await gateway.topicWords('A1')).toEqual({ title: 'T', premise: 'P' });
    expect(await gateway.openAgendaTitles('A1')).toEqual([splitAgendaTitle('T', 'U')]);
    expect(await gateway.raiseAgenda({} as never, 'req-1')).toEqual({ id: 'A6' });
    expect(world.calls[1]!.request).toEqual({ query: { topic: 'A1', state: 'open' } });
    expect(world.calls[2]!.request).toEqual({ body: {}, headers: { 'x-fy-request-id': 'req-1' } });
  });
});
