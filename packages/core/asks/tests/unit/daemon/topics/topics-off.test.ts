import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
const FAR = '9999-01-01T00:00:00.000Z';
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
/** The Topics plugin as the service asks it, at each call. */
let live: boolean | undefined = true;
/** What runs on a topic, from Board: a number the case sets. */
let running = 0;
const activity = ((key: string) =>
  key === 'board' ? { runningOn: async () => running } : { active: async () => [] }) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity,
    topicsLive: () => live as boolean,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const topicOf = async (title: string): Promise<string> => {
  const made = await call({
    method: 'POST',
    path: '/v1/topics',
    headers: human as never,
    body: JSON.stringify({ topic: { title, premise: 'P', tabs: [] } }),
  });
  return (jsonBody(made) as { id: string }).id;
};
const stateOf = async (id: string) => (await topics.readTopic(id as never, { existing: false }))?.state;

describe('while topics are off, nothing is archived and no reconcile runs; a topic is still woken', () => {
  test('on: an idle topic is listed and archived', async () => {
    live = true;
    running = 0;
    const id = await topicOf('Listed while on');
    const due = await topics.dueTopics(FAR, 100);
    const listed = due.find(row => row.id === id);
    expect(listed).toBeDefined();
    expect(await topics.archiveTopic(id, FAR, listed?.version)).toBe('archived');
    expect(await stateOf(id)).toBe('archived');
  });

  test('off: nothing is listed, an archive is declined, and the topic stays open', async () => {
    live = true;
    const id = await topicOf('Kept while off');
    live = false;
    expect((await topics.dueTopics(FAR, 100)).find(row => row.id === id)).toBeUndefined();
    expect(await topics.archiveTopic(id, FAR, 0)).toBe('in_use');
    expect(await stateOf(id)).toBe('open');
  });

  test('off: the reconcile pass does nothing (it reads no activity, writes nothing)', async () => {
    live = false;
    await expect(topics.reconcileArchivedTopics()).resolves.toBeUndefined();
  });

  test('off: a task put on an archived topic still opens it again (touch stays on)', async () => {
    live = true;
    running = 0;
    const id = await topicOf('Woken while off');
    const listed = (await topics.dueTopics(FAR, 100)).find(row => row.id === id);
    expect(await topics.archiveTopic(id, FAR, listed?.version)).toBe('archived');
    live = false;
    running = 1;
    await topics.touch(id as never);
    expect(await stateOf(id)).toBe('open');
  });

  test('absent means on: no answer is not off', async () => {
    live = undefined;
    running = 0;
    const id = await topicOf('Absent means on');
    const listed = (await topics.dueTopics(FAR, 100)).find(row => row.id === id);
    expect(listed).toBeDefined();
  });
});
