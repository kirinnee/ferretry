/** The client call of the topic cards: an older daemon (404 or 400 AT THIS ADDRESS) is `undefined`; any other failure is an error, never an empty list. */
import { describe, expect, test } from 'bun:test';
import { readTopicCards, type TopicCall } from '../../../contract/index.ts';

const answering = (answer: () => unknown): { client: TopicCall; calls: { route: string; init?: unknown }[] } => {
  const calls: { route: string; init?: unknown }[] = [];
  return {
    calls,
    client: {
      call: async (route, init) => {
        calls.push({ route, init });
        return answer();
      },
    },
  };
};
const failing = (status: number) => () => {
  throw Object.assign(new Error(`status ${String(status)}`), { status });
};
const CARD = {
  id: 'A12',
  title: 'T',
  line: { text: 'Ready.', kind: 'status' },
  waiting: 2,
  decisions: 5,
  changedAt: '2026-12-27T08:00:00.000Z',
  lead: { id: 'my0-abc' },
  futureField: 'a later build adds this',
};

describe('reading the cards', () => {
  test('asks the one address, with the ferret when it is wanted, and ignores a key it does not know', async () => {
    const world = answering(() => ({
      cards: [CARD],
      more: false,
      total: 1,
      asOf: '2026-12-27T08:01:00.000Z',
      futureKey: 1,
    }));
    const read = await readTopicCards(world.client, 'my0-abc');
    expect(world.calls).toEqual([{ route: 'GET /v1/topic-overview', init: { query: { ferret: 'my0-abc' } } }]);
    expect(String(read?.cards[0]?.id)).toBe('A12');
    expect(read?.cards[0]?.waiting).toBe(2);
  });
  test('no ferret is no query', async () => {
    const world = answering(() => ({ cards: [], more: false, total: 0, asOf: 'x' }));
    await readTopicCards(world.client);
    expect(world.calls[0]?.init).toEqual({});
  });
  test('an older daemon (404 or 400 at this address) is "not there": undefined', async () => {
    expect(await readTopicCards(answering(failing(404)).client)).toBeUndefined();
    expect(await readTopicCards(answering(failing(400)).client)).toBeUndefined();
  });
  test('any other failure is an error, never an empty list: 500, 403, no status at all', async () => {
    for (const status of [500, 403, 401])
      await expect(readTopicCards(answering(failing(status)).client)).rejects.toThrow(`status ${String(status)}`);
    await expect(
      readTopicCards({
        call: async () => {
          throw new Error('offline');
        },
      }),
    ).rejects.toThrow('offline');
  });
  test('a read that is not the shape is refused, not drawn', async () => {
    await expect(readTopicCards(answering(() => ({ cards: 'x' })).client)).rejects.toThrow();
  });
});
