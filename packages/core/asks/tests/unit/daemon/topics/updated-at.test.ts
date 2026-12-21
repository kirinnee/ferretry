/**
 * WHEN A TOPIC LAST CHANGED (`updatedAt`, Work E16 fix 2): the newest of the topic's own write and the last change of any agenda a read lists
 * (a rewrite, a new round, the moment it ended). It is the one clock the topic page's "Updated N ago" reads, so an empty topic has one and
 * answering or rewriting an agenda moves it, though `agenda.at` (the raise time) never does. ONE counting clock serves Asks and the topics,
 * so the instants order as real ones would.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
let tick = 0;
const clock = (): string => {
  tick += 1;
  return new Date(Date.parse('2026-12-08T12:00:00.000Z') + tick * 1_000).toISOString();
};

beforeAll(async () => {
  rig = await asksRig({ now: clock });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: clock },
    publish: { changed: payload => void rig.published.changed.push(payload) },
    activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never,
  });
  call = routeDispatcher(topicRoutes(topics));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown) =>
  await call({
    method,
    path,
    query: [],
    headers: who as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] };
const agendaBody = (topic: string, whereWeAre = 'Waiting on you.') => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre,
  rounds: [{ action: { type: 'got-it' }, after: 'Closed.' }],
  links: { tasks: [], artifacts: [] },
});
const make = async (path: string, body: unknown): Promise<{ id: string; etag: string }> => {
  const made = await send('POST', path, agentIn(LEAD), body);
  expect(made.status).toBe(200);
  return jsonBody(made) as { id: string; etag: string };
};
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readTopic = async (id: string) => jsonBody(await send('GET', `/v1/topics/${id}`, human)) as any;
const instant = (read: { updatedAt: string }): number => Date.parse(read.updatedAt);

describe('when a topic last changed', () => {
  test('an empty topic has one, and rewriting the topic moves it', async () => {
    const made = await make('/v1/topics', { topic: TOPIC });
    const first = await readTopic(made.id);
    expect(Number.isNaN(instant(first))).toBe(false);
    const put = await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), {
      etag: made.etag,
      topic: { ...TOPIC, premise: 'Rewritten.' },
    });
    expect(put.status).toBe(200);
    expect(instant(await readTopic(made.id))).toBeGreaterThan(instant(first));
  });

  test('answering an agenda moves it, though no raised time did', async () => {
    const topic = await make('/v1/topics', { topic: TOPIC });
    const agenda = await make('/v1/agendas', { agenda: agendaBody(topic.id) });
    const before = await readTopic(topic.id);
    const done = await send('POST', `/v1/agendas/${agenda.id}/answer`, human, {
      etag: agenda.etag,
      reply: { type: 'got-it' },
    });
    expect(done.status).toBe(200);
    const after = await readTopic(topic.id);
    expect(after.agendas[0].at).toBe(before.agendas[0].at);
    expect(instant(after)).toBeGreaterThan(instant(before));
  });

  test('rewriting an agenda moves it too', async () => {
    const topic = await make('/v1/topics', { topic: TOPIC });
    const agenda = await make('/v1/agendas', { agenda: agendaBody(topic.id) });
    const before = await readTopic(topic.id);
    const put = await send('PUT', `/v1/agendas/${agenda.id}`, agentIn(LEAD), {
      etag: agenda.etag,
      agenda: agendaBody(topic.id, 'A different place.'),
    });
    expect(put.status).toBe(200);
    expect(instant(await readTopic(topic.id))).toBeGreaterThan(instant(before));
  });
});
