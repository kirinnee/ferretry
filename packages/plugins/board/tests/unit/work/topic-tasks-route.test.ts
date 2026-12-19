import { describe, expect, it } from 'bun:test';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { topicTasksRoutes } from '../../../daemon/routes/topic-tasks.ts';
import { MAX_TOPIC_TASKS } from '../../../contract/index.ts';
import { boardTask } from '../app/board-support.ts';

const call = (ask: string) =>
  ({
    request: {
      method: 'GET',
      path: '/',
      query: new Map(),
      headers: new Map(),
      arrival: { kind: 'local' },
      text: async () => '',
    },
    params: new Map([['ask', ask]]),
  }) as never;

const handler = (sub: Parameters<typeof topicTasksRoutes>[0]) => topicTasksRoutes(sub)['GET /v1/board/topics/:ask'];
const bodyOf = async (response: Awaited<ReturnType<ReturnType<typeof handler>>>) => JSON.parse(String(response.body));
const viewOf = (id: string) => ({
  card: boardTask(id, { lane: 'doing', badges: [], effectiveTopic: null }),
  laneSet: null,
});

describe('GET /v1/board/topics/:ask', () => {
  it('answers each task of the topic as the board’s own view, and says when the list is whole', async () => {
    const asked: [string, number][] = [];
    const route = handler({
      ids: async (ask, limit) => {
        asked.push([ask, limit]);
        return ['F1', 'F2'];
      },
      card: async id => viewOf(id) as never,
    });
    const body = await bodyOf(await route(call('A7')));
    expect(asked).toEqual([['A7', MAX_TOPIC_TASKS + 1]]);
    expect(body.ask).toBe('A7');
    expect(body.tasks.map((each: { id: string }) => each.id)).toEqual(['F1', 'F2']);
    expect(body.more).toBe(false);
  });

  it('lists at most the cap and says there are more', async () => {
    const ids = Array.from({ length: MAX_TOPIC_TASKS + 1 }, (_, n) => `F${n + 1}`);
    const body = await bodyOf(
      await handler({ ids: async () => ids, card: async id => viewOf(id) as never })(call('A7')),
    );
    expect(body.tasks.length).toBe(MAX_TOPIC_TASKS);
    expect(body.more).toBe(true);
  });

  it('leaves out a task that is gone by the time it is read, and an id that is not a task id', async () => {
    const route = handler({
      ids: async () => ['F1', 'F2', 'not-a-task'],
      card: async id => {
        if (id === 'F1') throw new BoardError('not-found', 'no such task');
        return viewOf(id) as never;
      },
    });
    const body = await bodyOf(await route(call('A7')));
    expect(body.tasks.map((each: { id: string }) => each.id)).toEqual(['F2']);
  });

  it('passes any other failure of a task read on', async () => {
    const route = handler({ ids: async () => ['F1'], card: async () => Promise.reject(new Error('disk')) });
    await expect(route(call('A7'))).rejects.toThrow('disk');
  });

  it('refuses a topic that is not an ask id (400) and a list that cannot be read (503)', async () => {
    const sub = { ids: async () => Promise.reject(new Error('db')), card: async () => viewOf('F1') as never };
    await expect(handler(sub)(call('nope'))).rejects.toMatchObject({ status: 400 });
    await expect(handler(sub)(call('A7'))).rejects.toMatchObject({ status: 503 });
  });
});
