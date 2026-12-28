import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/** Kirin's 3:52 PM order, number 4: an ask that only says the title comes back once; the second time it goes through without that part. */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let routes: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  routes = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

let made = 0;
const choice = (title: string, need: string) => {
  made += 1;
  return {
    newTopic: `Gate number ${made}`,
    title,
    type: 'choice',
    about: 'A new gate in a calm colour.',
    context:
      'The old gate fell in the storm. A new one stands in the garden, bare wood. Only its colour is open, and the painter comes on Monday.',
    where: 'The gate is bare wood.',
    need,
    tabs: 'not-needed',
    after: 'I paint it.',
    options: [{ label: 'Green' }, { label: 'Grey' }],
    recommended: 'Green',
    why: 'It fits the hedge.',
  };
};
const add = async (item: object, who: object = agentIn('need-lead')) =>
  await routes({
    method: 'POST',
    path: '/v1/agendas',
    headers: who as never,
    body: JSON.stringify({ item, newItem: { reason: 'fixture' } }),
  });

describe('an ask that only says the title', () => {
  test('goes back once with one sentence, then goes through without the ask', async () => {
    const item = choice('Pick the colour of the new gate', 'Pick the colour of the new gate.');
    const back = await add(item);
    expect(back.status).toBe(400);
    expect((jsonBody(back) as { error: string }).error).toStartWith('need says what the title says');
    const through = await add(item);
    expect(through.status).toBe(200);
    const { id } = jsonBody(through) as { id: string };
    const read = await topics.readAgenda(id as never, { existing: false });
    expect(read?.page?.leftOut).toContain('need');
  });

  test('an ask of its own, and the owner, are never held', async () => {
    const own = choice('Pick the colour of the other gate', 'Green or grey? The painter comes on Monday.');
    expect((await add(own)).status).toBe(200);
    const owners = choice('Pick the colour of the third gate', 'Pick the colour of the third gate');
    expect((await add(owners, human)).status).toBe(200);
  });
});

describe('every part may be null', () => {
  test('null is the word not-needed (about, where, need, tabs), no part (basis, context) and nothing follows (after)', async () => {
    const item = {
      ...choice('Pick the colour of the fourth gate', 'Green or grey? The painter comes on Monday.'),
      about: null,
      where: null,
      tabs: null,
      basis: null,
      after: null,
    };
    const added = await add(item);
    expect([added.status, added.status === 200 ? '' : added.body]).toEqual([200, '']);
    const { id } = jsonBody(added) as { id: string };
    const read = await topics.readAgenda(id as never, { existing: false });
    expect(read?.page?.leftOut).toEqual(expect.arrayContaining(['about', 'where', 'tabs']));
    expect(read?.page?.leftOut).not.toContain('need');
    expect(read?.agenda.rounds.at(-1)?.after).toBe('Nothing follows.');
  });

  test('a null need is left out too, and every part null is still refused (say at least one)', async () => {
    // A choice that asks nothing in words (the buttons say it) is fine; a Got it with no need stays refused, as it was (it is a topic then).
    const quiet = await add({ ...choice('The fence is painted', 'x'), need: null });
    expect([quiet.status, quiet.status === 200 ? '' : quiet.body]).toEqual([200, '']);
    const none = await add({ ...choice('Nothing at all', 'x'), about: null, where: null, need: null });
    expect(none.status).toBe(400);
  });
});
