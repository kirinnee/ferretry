import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  call = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: NOW },
        publish: { changed: () => undefined },
        activity: idle,
      }),
      undefined,
      false,
    ),
  );
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const STEPS = [
  { id: 'one', text: 'Do the first job' },
  { id: 'two', text: 'Do the second job' },
  { id: 'three', text: 'Do the third job' },
];
const todo = (topic: string, over: Record<string, unknown>) =>
  itemFile({
    topic,
    title: 'Three jobs',
    type: 'todo',
    about: 'Why it matters.',
    where: 'Where it stands.',
    need: 'Please do these.',
    tabs: 'not-needed',
    steps: STEPS,
    after: 'It will be done.',
    ...over,
  });

/** A to-do with three steps, all three done and sent: the owner answered it. */
const answeredList = async (who: string) => {
  const lead = agentIn(who);
  const topic = (
    jsonBody(
      await send('POST', '/v1/topics', lead, { topic: { title: `List of ${who}`, premise: 'P', tabs: [] } }),
    ) as {
      id: string;
    }
  ).id;
  const made = await send('POST', '/v1/agendas', lead, { item: todo(topic, {}) });
  const id = (jsonBody(made) as { id: string }).id;
  for (const step of STEPS)
    expect(
      (await send('PUT', `/v1/agendas/${id}/ticks`, human, { round: 1, step: step.id, text: step.text, done: true }))
        .status,
    ).toBe(200);
  const read = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
  const reply = await send('POST', `/v1/agendas/${id}/answer`, human, {
    etag: read.etag,
    reply: { type: 'form', values: { steps: STEPS.map(step => step.text) } },
  });
  expect(reply.status).toBe(200);
  const after = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
  return { lead, topic, id, etag: after.etag };
};

describe('a finished list does not come back as the same list', () => {
  test('only the title is new: refused', async () => {
    const { lead, topic, id, etag } = await answeredList('f-list-1');
    const put = await send('PUT', `/v1/agendas/${id}`, lead, {
      etag,
      item: todo(topic, { title: 'Three jobs again' }),
    });
    expect(put.status).toBe(400);
  });

  test('a step taken out, the rest all done: refused', async () => {
    const { lead, topic, id, etag } = await answeredList('f-list-2');
    const put = await send('PUT', `/v1/agendas/${id}`, lead, { etag, item: todo(topic, { steps: STEPS.slice(0, 2) }) });
    expect(put.status).toBe(400);
  });

  test('a step added is a real next list: it passes', async () => {
    const { lead, topic, id, etag } = await answeredList('f-list-3');
    const steps = [...STEPS, { id: 'four', text: 'Do the fourth job' }];
    const put = await send('PUT', `/v1/agendas/${id}`, lead, { etag, item: todo(topic, { steps }) });
    expect([put.status, put.status === 200 ? '' : JSON.stringify(put.body)]).toEqual([200, '']);
  });

  test('a step reworded is a real next list: it passes', async () => {
    const { lead, topic, id, etag } = await answeredList('f-list-4');
    const steps = [STEPS[0], STEPS[1], { id: 'three', text: 'Do the third job properly' }];
    const put = await send('PUT', `/v1/agendas/${id}`, lead, { etag, item: todo(topic, { steps }) });
    expect([put.status, put.status === 200 ? '' : JSON.stringify(put.body)]).toEqual([200, '']);
  });
});
