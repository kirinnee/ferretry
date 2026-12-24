/**
 * WHEN AN AGENDA ENDED (`closedAt`, Work E16): a summary says when its agenda was raised (`at`, unchanged everywhere) and, once it has
 * ended, when (`closedAt`), on the topic read and on a page of the closed list alike. The topic page's Log orders an ended agenda by it.
 * An agenda still open has none. HOW it ended without an answer (`closeReason`: approved, refused, withdrawn…) rides beside it, so the Log can word an
 * approved spec's agenda "approved" and not "dismissed" (Asks keeps a closed-by-its-writer agenda in the `dismissed` state). ONE counting clock serves Asks and the topics, so the instants order as real ones would.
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
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown) =>
  await call({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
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

describe('when an agenda ended', () => {
  test('an answered agenda carries its closing time beside its raised time, on the topic read and on the closed list; an open one has none', async () => {
    const topic = await make('/v1/topics', { topic: TOPIC });
    const ended = await make('/v1/agendas', { agenda: agendaBody(topic.id) });
    const open = await make('/v1/agendas', { agenda: agendaBody(topic.id, 'Still waiting.') });
    const done = await send('POST', `/v1/agendas/${ended.id}/answer`, human, {
      etag: ended.etag,
      reply: { type: 'got-it' },
    });
    expect(done.status).toBe(200);

    const read = await readTopic(topic.id);
    const first = read.agendas.find((each: { id: string }) => each.id === ended.id);
    const second = read.agendas.find((each: { id: string }) => each.id === open.id);
    expect(Date.parse(first.closedAt)).toBeGreaterThan(Date.parse(first.at));
    expect(second.closedAt).toBeUndefined();
    expect(second.at).toBeDefined();

    const listed = jsonBody(await send('GET', `/v1/agendas?topic=${topic.id}&state=closed`, human)) as {
      agendas: { id: string; at: string; closedAt?: string }[];
    };
    expect(listed.agendas.map(each => each.id)).toEqual([ended.id]);
    expect(listed.agendas[0]?.closedAt).toBe(first.closedAt);
    expect(listed.agendas[0]?.at).toBe(first.at);
  });

  test('an agenda its writer closed carries the reason it was closed with (approved, refused, withdrawn), on the topic read and the closed list; an answered one carries none', async () => {
    const topic = await make('/v1/topics', { topic: TOPIC });
    const approved = await make('/v1/agendas', { agenda: agendaBody(topic.id, 'Approved.') });
    const refused = await make('/v1/agendas', { agenda: agendaBody(topic.id, 'Refused.') });
    const answered = await make('/v1/agendas', { agenda: agendaBody(topic.id, 'Answered.') });
    const service = rig.service().view('asks');
    await service.close(approved.id as never, { reason: 'approved' }, { requestId: 'close-approved', by: 'host' });
    await service.close(refused.id as never, { reason: 'refused' }, { requestId: 'close-refused', by: 'host' });
    await send('POST', `/v1/agendas/${answered.id}/answer`, human, { etag: answered.etag, reply: { type: 'got-it' } });

    const read = await readTopic(topic.id);
    const reasonOf = (id: string): string | undefined =>
      read.agendas.find((each: { id: string }) => each.id === id).closeReason;
    expect(reasonOf(approved.id)).toBe('approved');
    expect(reasonOf(refused.id)).toBe('refused');
    expect(reasonOf(answered.id)).toBeUndefined();

    const listed = jsonBody(await send('GET', `/v1/agendas?topic=${topic.id}&state=closed`, human)) as {
      agendas: { id: string; state: string; closeReason?: string }[];
    };
    expect(listed.agendas.find(each => each.id === approved.id)).toMatchObject({
      state: 'dismissed',
      closeReason: 'approved',
    });
    expect(listed.agendas.find(each => each.id === refused.id)?.closeReason).toBe('refused');
  });

  test('an agenda the owner ANSWERED gains how it came out, once, from its raiser; the answer and the time it ended stay', async () => {
    const topic = await make('/v1/topics', { topic: TOPIC });
    const asked = await make('/v1/agendas', { agenda: agendaBody(topic.id, 'Asked.') });
    const other = await make('/v1/agendas', { agenda: agendaBody(topic.id, 'Other.') });
    for (const each of [asked, other])
      await send('POST', `/v1/agendas/${each.id}/answer`, human, { etag: each.etag, reply: { type: 'got-it' } });
    const before = (await readTopic(topic.id)).agendas.find((each: { id: string }) => each.id === asked.id);
    expect(before).toMatchObject({ state: 'answered' });
    expect(before.closeReason).toBeUndefined();

    const service = rig.service().view('asks');
    const closeIt = async (id: string, reason: 'changes-asked' | 'not-now' | 'withdrawn', by: string) =>
      await service.close(id as never, { reason }, { requestId: `settle-${id}-${reason}-${by}`, by });
    // Not the raiser, not the owner: refused, and nothing is written.
    await expect(closeIt(asked.id, 'changes-asked', 'f-stranger')).rejects.toThrow();
    await closeIt(asked.id, 'changes-asked', LEAD);
    // The first outcome stands: a second one, and one that is no outcome (a withdrawal of an answered ask), change nothing.
    await closeIt(asked.id, 'not-now', LEAD);
    await closeIt(other.id, 'withdrawn', LEAD);

    const read = await readTopic(topic.id);
    const asking = read.agendas.find((each: { id: string }) => each.id === asked.id);
    expect(asking).toMatchObject({ state: 'answered', closeReason: 'changes-asked', closedAt: before.closedAt });
    expect(read.agendas.find((each: { id: string }) => each.id === other.id)).toMatchObject({ state: 'answered' });
    expect(read.agendas.find((each: { id: string }) => each.id === other.id).closeReason).toBeUndefined();
    // Still the owner's answer, as ever.
    const agenda = jsonBody(await send('GET', `/v1/agendas/${asked.id}`, human)) as { closedAs?: string };
    expect(agenda.closedAs).toBe('answered');
  });
});
