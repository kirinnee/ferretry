import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../routes/support.ts';

/** What a ferret holds here, as rows: every open topic and item of its own, and nothing of anybody else. */
const START = Date.UTC(2026, 11, 30, 9, 0, 0);
let tick = 0;
const clock = { now: () => new Date(START + tick * 60_000).toISOString() };
let rig: AsksRig;
let topics: TopicsService;
let off = false;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: () => clock.now() });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    ferretFacts: async () => ({ ended: false, project: 'garden' }),
    topicsLive: () => !off,
  } as never);
  call = routeDispatcher(topicRoutes(topics));
});
afterAll(async () => await rig.dispose());

const post = async (who: string, path: string, body: object): Promise<string> => {
  const made = await call({ method: 'POST', path, headers: agentIn(who) as never, body: JSON.stringify(body) });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};
const topic = async (who: string, title: string) =>
  await post(who, '/v1/topics', {
    topic: { title, premise: 'About it.', tabs: [] },
    newItem: { reason: 'another thing' },
  });
const item = async (who: string, on: string, title: string) =>
  await post(who, '/v1/agendas', {
    item: {
      topic: on,
      title,
      type: 'got-it',
      overview: [{ label: 'Context', text: 'Something about the place.' }],
      now: 'It is measured.',
      tabs: 'not-needed',
      after: 'Nothing more.',
    },
    newItem: { reason: 'another thing' },
  });

describe('what a ferret holds', () => {
  test('is its topics with their last change and open items, and its items, and no one else’s', async () => {
    const fence = await topic('amber', 'Garden fence');
    const roof = await topic('amber', 'Roof tiles');
    await topic('birch', 'Kitchen tap');
    tick = 60;
    const post1 = await item('amber', fence, 'Which posts');
    tick = 90;
    await item('birch', fence, 'Who digs the holes');
    const held = await topics.heldWork('amber');
    expect(held.topics).toEqual([
      { id: roof as never, title: 'Roof tiles', updatedAt: new Date(START).toISOString(), openItems: 0 },
      { id: fence as never, title: 'Garden fence', updatedAt: clock.now(), openItems: 2 },
    ]);
    expect(held.items).toEqual([
      {
        id: post1 as never,
        title: 'Which posts',
        state: 'open',
        waiting: 'owner',
        at: new Date(START + 60 * 60_000).toISOString(),
      },
    ]);
    expect([held.standing, held.moreTopics]).toEqual([[], undefined]);
  });

  test('of 60 topics every one is there', async () => {
    for (let n = 0; n < 60; n += 1)
      await topic('cedar', `Bread number ${n} of the ${'abcdefghij'[n % 10]} oven ${n * 7}`);
    expect((await topics.heldWork('cedar')).topics).toHaveLength(60);
  });

  test('a topic that was put away is not held, and with topics off there is no word of them', async () => {
    const shed = await topic('fern', 'The shed');
    expect((await topics.heldWork('fern')).topics).toHaveLength(1);
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [{ sql: "UPDATE asks SET state = 'archived' WHERE id = ?", params: [Number(shed.slice(1))] }],
      changes: [],
    });
    expect((await topics.heldWork('fern')).topics).toEqual([]);
    off = true;
    const held = await topics.heldWork('amber');
    off = false;
    expect([held.topics, held.items.length]).toEqual([undefined, 1]);
  });
});
