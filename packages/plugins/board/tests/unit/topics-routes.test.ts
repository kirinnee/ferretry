import { describe, expect, test } from 'bun:test';
import type { BoardCaller } from '../../daemon/lib/board/index.ts';
import { BoardError } from '../../daemon/lib/board/index.ts';
import { type TopicsSubsystem, topicRoutes } from '../../daemon/routes/topics.ts';

const asked: unknown[] = [];
const topics: TopicsSubsystem = {
  tree: async topic => {
    asked.push(['tree', topic]);
    if (topic === 'A404') throw new BoardError('not-found', 'there is no topic ^A404 on this machine');
    return {
      topic: { id: topic, title: 'T', state: 'open' },
      top: [],
      tasks: [],
      lanes: {},
      counts: { total: 0, open: 0, closed: 0 },
      todo: [],
      truncated: false,
    };
  },
  move: async (topic, request, caller: BoardCaller) => {
    asked.push(['move', topic, request, caller]);
    return { from: topic, to: request.to, moved: [...request.tasks], already: [] };
  },
  decisions: async topic => {
    asked.push(['decisions', topic]);
    return { decisions: [], ...(topic === undefined ? {} : { topic }) };
  },
};
const routes = topicRoutes(topics);

const call = (
  options: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: unknown;
    actor?: string;
    credential?: unknown;
  } = {},
) =>
  ({
    request: {
      method: 'GET',
      path: '/x',
      query: new Map(Object.entries(options.query ?? {}).map(([key, value]) => [key, [value]])),
      headers: new Map(),
      arrival: { kind: 'local' },
      text: async () =>
        options.body === undefined
          ? ''
          : typeof options.body === 'string'
            ? options.body
            : JSON.stringify(options.body),
    },
    params: new Map(Object.entries(options.params ?? {})),
    actor: options.actor ?? 'admin-cli',
    credential: options.credential ?? { kind: 'authenticated', tokenClass: 'admin' },
  }) as never;

const status = async (work: Promise<unknown>): Promise<number> =>
  await work.then(
    answer => (answer as { status: number }).status,
    (error: { status?: number }) => error.status ?? 500,
  );

describe('the topic routes', () => {
  test('read a topic by its number in the path, in small letters too', async () => {
    asked.length = 0;
    expect(await status(routes['GET /v1/board/topics/:ask'](call({ params: { ask: 'a7' } })))).toBe(200);
    await routes['GET /v1/board/topics/:ask'](call({ params: { ask: 'A7' } }));
    expect(asked).toEqual([
      ['tree', 'A7'],
      ['tree', 'A7'],
    ]);
  });

  test('answer a bad id with 400 and an unknown topic with 404', async () => {
    expect(await status(routes['GET /v1/board/topics/:ask'](call({ params: { ask: 'topic' } })))).toBe(400);
    expect(await status(routes['GET /v1/board/topics/:ask'](call({ params: { ask: '' } })))).toBe(400);
    expect(await status(routes['GET /v1/board/topics/:ask'](call({ params: { ask: 'A404' } })))).toBe(404);
  });

  test('move: the body is parsed, and the caller is the server-derived one, never the body’s', async () => {
    asked.length = 0;
    const owner = await routes['POST /v1/board/topics/:ask/move'](
      call({ params: { ask: 'A1' }, body: { to: 'A2', tasks: ['F1'], agenda: 'A5' } }),
    );
    expect((owner as { status: number }).status).toBe(200);
    await routes['POST /v1/board/topics/:ask/move'](
      call({
        params: { ask: 'A1' },
        body: { to: 'A2', tasks: ['F1'] },
        actor: 'ferret:lead',
        credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'lead' },
      }),
    );
    expect(asked).toEqual([
      ['move', 'A1', { to: 'A2', tasks: ['F1'], agenda: 'A5' }, { kind: 'owner', via: 'admin-token' }],
      ['move', 'A1', { to: 'A2', tasks: ['F1'] }, { kind: 'ferret', ferret: 'lead' }],
    ]);
  });

  test('move: a body that is not a move is 400, and a stranger is 403', async () => {
    expect(
      await status(routes['POST /v1/board/topics/:ask/move'](call({ params: { ask: 'A1' }, body: { to: 'A2' } }))),
    ).toBe(400);
    expect(await status(routes['POST /v1/board/topics/:ask/move'](call({ params: { ask: 'A1' }, body: 'nope' })))).toBe(
      400,
    );
    expect(
      await status(
        routes['POST /v1/board/topics/:ask/move'](
          call({ params: { ask: 'A1' }, body: { to: 'A2', tasks: ['F1'] }, actor: 'warden', credential: undefined }),
        ),
      ),
    ).toBe(403);
  });

  test('decisions: all, or narrowed by ?topic=', async () => {
    asked.length = 0;
    await routes['GET /v1/board/work/decisions'](call());
    await routes['GET /v1/board/work/decisions'](call({ query: { topic: '' } }));
    await routes['GET /v1/board/work/decisions'](call({ query: { topic: 'a7' } }));
    expect(asked).toEqual([
      ['decisions', undefined],
      ['decisions', undefined],
      ['decisions', 'A7'],
    ]);
    for (const topic of ['seven', '^A7'])
      expect(await status(routes['GET /v1/board/work/decisions'](call({ query: { topic } })))).toBe(400);
    expect(await status(routes['GET /v1/board/topics/:ask'](call({ params: { ask: '^A7' } })))).toBe(400);
  });
});
