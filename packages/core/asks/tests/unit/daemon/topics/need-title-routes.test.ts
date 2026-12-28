import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../routes/support.ts';

/** Every part of an item may be null; the daemon refuses nothing for an ask that says the title again and leaves nothing out of what a ferret wrote. */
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
  return itemFile({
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
  });
};
const add = async (item: object, who: object = agentIn('need-lead')) =>
  await routes({
    method: 'POST',
    path: '/v1/agendas',
    headers: who as never,
    body: JSON.stringify({ item, newItem: { reason: 'fixture' } }),
  });

describe('every part may be null', () => {
  test('an ask that says the title again is written as it stands', async () => {
    const item = choice('Pick the colour of the new gate', 'Pick the colour of the new gate.');
    const through = await add(item);
    expect(through.status).toBe(200);
    const { id } = jsonBody(through) as { id: string };
    const read = await topics.readAgenda(id as never, { existing: false });
    expect(read?.page?.leftOut ?? []).not.toContain('need');
  });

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
