import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ANSWER_ON_ITEM, agendaDiscussMessage } from '../../../../contract/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';
import cli from '../../../../cli/index.ts';
import manifest from '../../../../manifest.ts';

/**
 * "Answer the owner on the item" is taught in six places. Each says it with ONE sentence ({@link ANSWER_ON_ITEM}), and what that sentence
 * teaches is RUN here through the real door: the new kind takes the answer in `where` and refuses an `answer:` key, so a hint that still
 * said "add an `answer:` line" would send a ferret to an exit 1.
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const CHOICE_ITEM = (topic: string, over: Record<string, unknown> = {}) => ({
  topic,
  title: 'Pick a relay',
  type: 'choice',
  options: [{ label: 'Small' }, { label: 'Large' }],
  recommended: 'Small',
  why: 'It is cheaper.',
  about: 'The relay size is open.',
  where: 'Both sizes fit the budget.',
  need: 'not-needed',
  tabs: 'not-needed',
  after: 'The relay is ordered.',
  ...over,
});

const raise = async (who: string) => {
  const topic = (
    jsonBody(
      await send('POST', '/v1/topics', agentIn(who), { topic: { title: `Hints ${who}`, premise: 'P', tabs: [] } }),
    ) as {
      id: string;
    }
  ).id;
  const made = await send('POST', '/v1/agendas', agentIn(who), { item: CHOICE_ITEM(topic) });
  expect([made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([200, '']);
  const { id, etag } = jsonBody(made) as { id: string; etag: string };
  return { topic, id, etag };
};
const readOf = async (id: string) =>
  jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as {
    etag: string;
    state: string;
    agenda: { whereWeAre: string };
    page?: unknown;
  };

/** The put a ferret writes from a hint: the item with the answer where the hint says; the unchanged fields named as the refusal asks. */
const put = async (who: string, id: string, etag: string, item: object) => {
  const first = await send('PUT', `/v1/agendas/${id}`, agentIn(who), { etag, item });
  if (first.status === 200) return first;
  const named = /--still-true ([a-zA-Z,:]+)/u.exec(JSON.stringify(first.body))?.[1];
  if (named === undefined) return first;
  return await send('PUT', `/v1/agendas/${id}`, agentIn(who), { etag, item, stillTrue: named.split(',') });
};

describe('the one sentence', () => {
  test('names the three places an answer goes: where, why for a -k info item, an answer: line only without type:', () => {
    expect(ANSWER_ON_ITEM).toContain('in `where`');
    expect(ANSWER_ON_ITEM).toContain('`-k info` item: in `why`');
    expect(ANSWER_ON_ITEM).toContain('an item without `type:`: in an `answer:` line');
  });

  test('the discussion message the owner starts holds it, and keeps the sentence the parser looks for', () => {
    const words = agendaDiscussMessage({ id: 'A7', quote: 'Pick a relay' } as never, 'why that size?', 'fy');
    expect(words).toContain(ANSWER_ON_ITEM);
    expect(words).toContain('. Reply in chat to clear it up; ');
  });

  test('the gone `fy agenda answer` says it', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const half = cli.build?.({
      manifest,
      client: { call: async () => ({}) as never, subscribe: () => () => {} },
      io: { out: text => out.push(text), err: text => err.push(text), isTty: false },
      env: { FY_SESSION_ID: 'f1' },
      readText: async () => '',
      clock: { now: () => ({}) as never, nowMs: () => 0 },
    });
    const verbs = half?.verbs as unknown as Record<string, (invocation: unknown) => Promise<number>>;
    expect(await verbs['agenda answer <id> <text...>']?.({ args: ['A7', 'it is east'], options: {} })).toBe(1);
    expect(err.join('')).toContain(ANSWER_ON_ITEM);
  });
});

describe('what the sentence teaches, run through the real door', () => {
  test('a new item takes the answer in where, stays open and waiting; an answer: key is refused', async () => {
    const who = 'f-hint-1';
    const made = await raise(who);
    const refused = await send('PUT', `/v1/agendas/${made.id}`, agentIn(who), {
      etag: made.etag,
      item: CHOICE_ITEM(made.topic, { where: 'It is the small one.', answer: 'It is the small one.' }),
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('Unrecognized key');
    expect(JSON.stringify(refused.body)).toContain('answer');

    const accepted = await put(
      who,
      made.id,
      made.etag,
      CHOICE_ITEM(made.topic, { where: 'It is the small one: it fits.' }),
    );
    expect([accepted.status, accepted.status === 200 ? '' : JSON.stringify(accepted.body)]).toEqual([200, '']);
    const after = await readOf(made.id);
    expect(after.state).toBe('open');
    expect(JSON.stringify(after)).toContain('It is the small one: it fits.');
  });

  test('an item he already answered: the same put, as type: got-it, takes the answer and it is open again for him', async () => {
    const who = 'f-hint-2';
    const made = await raise(who);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: made.etag,
      reply: { type: 'choice', choice: 'Small' },
    });
    expect(answered.status).toBe(200);
    const mid = await readOf(made.id);
    expect(mid.state).toBe('answered');
    const back = await put(
      who,
      made.id,
      mid.etag,
      CHOICE_ITEM(made.topic, {
        type: 'got-it',
        options: undefined,
        recommended: undefined,
        why: undefined,
        where: 'You asked why Small: it is the cheaper one.',
      }),
    );
    expect([back.status, back.status === 200 ? '' : JSON.stringify(back.body)]).toEqual([200, '']);
    const after = await readOf(made.id);
    expect(after.state).toBe('open');
    expect(JSON.stringify(after)).toContain('You asked why Small: it is the cheaper one.');
  });
});
