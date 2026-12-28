import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ItemCreateSchema } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * An item that asks says what it is about to somebody who knows nothing of it (docs/agenda.md): held where a FERRET writes, new or anew, and
 * nowhere else. A Got it may go without, and so may the question "Commit it".
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let routes: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const publish = { changed: () => undefined };
  topics = new TopicsService({ store: rig.store(), asks: rig.service(), clock: { now: NOW }, publish, activity: idle });
  routes = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const LEAD = 'ctx-lead';
const CONTEXT = 'The shed keeps the bikes dry. It got a new roof last week. Only the colour of the door is open.';
let made = 0;
const choice = (over: Record<string, unknown> = {}): Record<string, unknown> => {
  made += 1;
  return {
    ...{
      newTopic: `Shed number ${made}`,
      title: `Door colour ${made}`,
      type: 'choice',
      about: 'A door in a calm colour.',
    },
    ...{ where: 'The door is bare wood.', need: 'Pick one.', tabs: 'not-needed', after: 'I paint it.' },
    ...{ options: [{ label: 'Green' }, { label: 'Grey' }], recommended: 'Green', why: 'It fits the garden.' },
    ...over,
  };
};
const send = async (method: string, path: string, who: object, body: object) =>
  await routes({ method, path, headers: who as never, body: JSON.stringify(body) });
const add = async (item: object, who: object = agentIn(LEAD)) =>
  await send('POST', '/v1/agendas', who, { item, newItem: { reason: 'fixture' } });
const sentence = (response: Awaited<ReturnType<typeof add>>) => (jsonBody(response) as { error: string }).error;

describe('an item that asks needs its context', () => {
  test('without one it is refused before anything is stored, with what to write', async () => {
    for (const over of [{}, { context: 'not-needed' }]) {
      const refused = await add(choice(over));
      expect(refused.status).toBe(400);
      expect(sentence(refused)).toStartWith('context is missing: this item asks something');
      expect(sentence(refused)).toContain('what this is, what happened until now, why it comes up now');
    }
    expect((await topics.ownTopics(LEAD))?.topics).toEqual([]);
  });

  test('a form and a to-do ask as well; a Got it and "Commit it" may go without', async () => {
    const none = { options: undefined, recommended: undefined, why: undefined };
    const fields = [{ id: 'colour', type: 'text', label: 'Which colour?' }];
    expect((await add(choice({ ...none, type: 'form', fields }))).status).toBe(400);
    const steps = [
      { id: 'a', text: 'Buy the paint' },
      { id: 'b', text: 'Wash the door' },
    ];
    expect((await add(choice({ ...none, type: 'todo', steps }))).status).toBe(400);
    expect((await add(choice({ ...none, type: 'got-it', need: 'Press Got it.' }))).status).toBe(200);
    const commit = { options: [{ label: 'Commit it' }, { label: 'Leave it' }], recommended: 'Commit it' };
    expect((await add(choice(commit))).status).toBe(200);
  });

  test('with one it stands on the item as Context; a rewrite that drops it is refused', async () => {
    const item = choice({ context: CONTEXT });
    const added = await add(item);
    expect(added.status).toBe(200);
    const { id, topic } = jsonBody(added) as { id: string; topic: string };
    const read = await topics.readAgenda(id as never, { existing: false });
    expect(read?.page?.around).toBe(CONTEXT);
    const { newTopic: _made, context: _context, ...said } = item;
    const rest = { ...said, topic, where: 'The door is sanded.' };
    const put = async (next: object) =>
      await send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), {
        ...{ etag: read?.etag, item: next },
        stillTrue: ['about', 'need', 'options', 'recommendation'],
      });
    expect(sentence(await put(rest))).toStartWith('context is missing');
    expect((await put({ ...rest, context: `${CONTEXT} The paint is dry.` })).status).toBe(200);
  });

  test('a poor context goes back once with what is missing, the same item again goes through; an urgent one is never held', async () => {
    const thin = 'P95 on r3 still over the gate, B did not help.';
    const poor = choice({ context: thin, newTopic: 'Poor context shed' });
    const back = await add(poor);
    expect(back.status).toBe(400);
    expect(sentence(back)).toStartWith('context is too thin for somebody who knows nothing of it');
    expect((await add(poor)).status).toBe(200);
    const urgent = choice({ context: thin, urgency: 2, newTopic: 'Urgent shed' });
    expect((await add(urgent)).status).toBe(200);
    const owner = choice({ context: thin, newTopic: 'Owner shed' });
    expect((await add(owner, human)).status).toBe(200);
  });

  test('a first tab of too many words is refused, new or anew; what was stored before reads and stays', async () => {
    const long = `${CONTEXT} ${'The door has a lock and a handle. '.repeat(10)}`.trim();
    const item = choice({ context: long, newTopic: 'Long shed' });
    const refused = await add(item);
    expect(refused.status).toBe(400);
    expect(sentence(refused)).toMatch(/^the first tab has \d+ words \(context \d+, about 6, where 5, need 2\)/u);
    // As an item stored before the limit: written by a part of the daemon.
    const old = await topics.createItem('asks', ItemCreateSchema.parse({ item, newItem: { reason: 'fixture' } }), {
      requestId: 'long-before',
      by: LEAD,
    });
    const read = await topics.readAgenda(old.id as never, { existing: false });
    expect(read?.page?.around).toBe(long);
    const { newTopic: _made, ...rest } = item;
    const put = async (next: object, who: object) =>
      await send('PUT', `/v1/agendas/${old.id}`, who, {
        ...{ etag: read?.etag, item: { ...rest, topic: old.topic, ...next } },
        stillTrue: ['about', 'need', 'where', 'options', 'recommendation'],
      });
    expect(sentence(await put({ title: 'The door' }, agentIn(LEAD)))).toStartWith('the first tab has ');
    expect((await put({ context: CONTEXT }, agentIn(LEAD))).status).toBe(200);
  });

  test('never held against the owner, nor a part of the daemon that raises through the service', async () => {
    expect((await add(choice(), human)).status).toBe(200);
    const own = await topics.createItem(
      'asks',
      ItemCreateSchema.parse({ item: choice(), newItem: { reason: 'fixture' } }),
      {
        requestId: 'ctx-service',
        by: LEAD,
      },
    );
    expect(own.id).toMatch(/^A\d+$/u);
  });
});
