import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * The limit of a header (160 characters, one line) is held where a FERRET writes: the topic routes, for a topic's `premise` and
 * `context` and an item's `about`, refused 400 `invalid` before anything is stored, with ONE sentence that names every part that is
 * too long. It is never held against the owner, and never against a daemon part that raises through the service (Board, Loops,
 * Warden, Logins, MCP: nobody would read a refusal at night). A topic or item stored long before the limit still reads, lists and
 * is answered.
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
/** The routes with a ferret's checks on, as the daemon runs them. */
let strict: ReturnType<typeof routeDispatcher>;
/** The same routes with the checks off (what a rig that writes the same thing many times uses): the old text this test stores. */
let lax: ReturnType<typeof routeDispatcher>;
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
  strict = routeDispatcher(topicRoutes(topics, undefined, true));
  lax = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (dispatch: typeof strict, method: string, path: string, who: object, body?: unknown) =>
  await dispatch({
    method,
    path,
    headers: who as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const textOf = (response: { body?: unknown }): string => {
  const parsed = typeof response.body === 'string' ? safe(response.body) : response.body;
  return typeof (parsed as { error?: unknown })?.error === 'string'
    ? (parsed as { error: string }).error
    : String(response.body);
};
function safe(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
const long = (size: number, word = 'x'): string => word.repeat(size);
const PREMISE_SENTENCE =
  'premise is 412 characters: a header of one short line (160 at most); put the rest on a page (tabs)';

const topicBody = (over: Record<string, unknown> = {}) => ({
  topic: { title: 'Fence plans', premise: 'The fence behind the shed.', context: '', tabs: [], ...over },
});
const item = (topic: string, title: string, over: Record<string, unknown> = {}) =>
  itemFile({
    topic,
    title,
    type: 'got-it',
    about: 'Why it matters.',
    where: 'Where it stands.',
    need: 'Press Got it.',
    tabs: 'not-needed',
    after: 'It will be done.',
    ...over,
  });
const topicOf = async (who: object, title: string, over: Record<string, unknown> = {}): Promise<string> => {
  const made = await send(strict, 'POST', '/v1/topics', who, topicBody({ title, ...over }));
  expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};
const etagOf = async (kind: 'topics' | 'agendas', id: string): Promise<string> =>
  (jsonBody(await send(strict, 'GET', `/v1/${kind}/${id}`, human)) as { etag: string }).etag;

describe('a ferret writes a topic', () => {
  test('with a premise over 160 characters: refused 400 invalid, with the sentence, and nothing is stored', async () => {
    const lead = agentIn('f-hl-1');
    const before = jsonBody(await send(strict, 'GET', '/v1/topics', human)) as { rows: unknown[] };
    const refused = await send(
      strict,
      'POST',
      '/v1/topics',
      lead,
      topicBody({ title: 'Too wordy', premise: long(412) }),
    );
    expect([refused.status, textOf(refused)]).toEqual([400, PREMISE_SENTENCE]);
    expect(refused.body).toContain('invalid');
    const after = jsonBody(await send(strict, 'GET', '/v1/topics', human)) as { rows: unknown[] };
    expect(after.rows.length).toBe(before.rows.length);
  });

  test('names premise AND context in ONE refusal, and the sentence says what to do', async () => {
    const refused = await send(
      strict,
      'POST',
      '/v1/topics',
      agentIn('f-hl-2'),
      topicBody({ title: 'Two long ones', premise: long(412), context: long(400) }),
    );
    expect(refused.status).toBe(400);
    const words = textOf(refused);
    expect(words).toContain('premise is 412 characters');
    expect(words).toContain('context is 400 characters');
    expect(words).toContain('160 at most');
    expect(words).toContain('320 at most');
    expect(words).toContain('put the rest on a page (tabs)');
  });

  test('with a header of exactly 160 characters, a context of 320 and the pages beside it: written', async () => {
    const lead = agentIn('f-hl-3');
    const made = await send(
      strict,
      'POST',
      '/v1/topics',
      lead,
      topicBody({
        title: 'Just short enough',
        premise: long(160),
        context: long(320),
        tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: long(5_000, 'plan ') }],
      }),
    );
    expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
  });

  test('rewritten with a premise over 160 characters (a PUT of an old topic): refused and nothing changes; shortened, it is written', async () => {
    const lead = agentIn('f-hl-4');
    // The old topic: stored long, before the limit, by a write the limit does not hold (the checks off).
    const made = await send(lax, 'POST', '/v1/topics', lead, topicBody({ title: 'Old and long', premise: long(412) }));
    expect(made.status).toBe(200);
    const id = (jsonBody(made) as { id: string }).id;
    // It still reads, lists and is read by the lead as it was stored.
    expect(textOf(await send(strict, 'GET', `/v1/topics/${id}`, lead))).toContain(long(412));
    const etag = await etagOf('topics', id);
    const back = await send(strict, 'PUT', `/v1/topics/${id}`, lead, {
      etag,
      topic: topicBody({ title: 'Old and long', premise: long(412) }).topic,
    });
    expect([back.status, textOf(back)]).toEqual([400, PREMISE_SENTENCE]);
    expect(await etagOf('topics', id)).toBe(etag);
    const short = await send(strict, 'PUT', `/v1/topics/${id}`, lead, {
      etag,
      topic: topicBody({ title: 'Old and long', premise: 'Short now.' }).topic,
    });
    expect([short.status, short.status === 200 ? '' : textOf(short)]).toEqual([200, '']);
  });

  test('a long premise on two lines is refused too (one line)', async () => {
    const refused = await send(
      strict,
      'POST',
      '/v1/topics',
      agentIn('f-hl-5'),
      topicBody({ title: 'Two lines', premise: 'First line.\nSecond line.' }),
    );
    expect([refused.status, textOf(refused)]).toEqual([
      400,
      'premise is 2 lines: a header of one short line (160 at most); put the rest on a page (tabs)',
    ]);
  });
});

describe('an item is written by a ferret', () => {
  test('with an about over 160 characters: refused 400 invalid, says to put the rest in where or a tab, and no item is made', async () => {
    const lead = agentIn('f-hl-6');
    const topic = await topicOf(lead, 'Items here');
    const refused = await send(strict, 'POST', '/v1/agendas', lead, {
      item: item(topic, 'Too wordy an about', { about: long(200) }),
    });
    expect([refused.status, textOf(refused)]).toEqual([
      400,
      'about is 200 characters: a header of one short line (160 at most); put the rest in `where` or a tab',
    ]);
    const open = textOf(await send(strict, 'GET', `/v1/agendas?topic=${topic}`, human));
    expect(open).not.toContain('Too wordy an about');
  });

  test('with about not-needed, or 160 characters: written', async () => {
    const lead = agentIn('f-hl-7');
    const topic = await topicOf(lead, 'Items fine');
    for (const [title, about] of [
      ['Not needed', 'not-needed'],
      ['Exactly 160', long(160)],
    ] as const) {
      const made = await send(strict, 'POST', '/v1/agendas', lead, { item: item(topic, title, { about }) });
      expect([title, made.status, made.status === 200 ? '' : textOf(made)]).toEqual([title, 200, '']);
    }
  });

  test('put back with the same long about and --still-true about: refused with the same sentence; shortened it is written', async () => {
    const lead = agentIn('f-hl-8');
    const topic = await topicOf(lead, 'Old items');
    // An item stored long, before the limit (the checks off).
    const made = await send(lax, 'POST', '/v1/agendas', lead, {
      item: item(topic, 'Old long about', { about: long(250) }),
    });
    expect(made.status).toBe(200);
    const id = (jsonBody(made) as { id: string }).id;
    // It still reads and the owner can answer it.
    const read = await send(strict, 'GET', `/v1/agendas/${id}`, human);
    expect(read.status).toBe(200);
    expect(textOf(read)).toContain(long(250));
    const etag = await etagOf('agendas', id);
    const back = await send(strict, 'PUT', `/v1/agendas/${id}`, lead, {
      etag,
      stillTrue: ['about', 'need'],
      item: item(topic, 'Old long about', { about: long(250), where: 'It moved on.' }),
    });
    expect([back.status, textOf(back)]).toEqual([
      400,
      'about is 250 characters: a header of one short line (160 at most); put the rest in `where` or a tab',
    ]);
    expect(await etagOf('agendas', id)).toBe(etag);
    const short = await send(strict, 'PUT', `/v1/agendas/${id}`, lead, {
      etag,
      stillTrue: ['need'],
      item: item(topic, 'Old long about', { about: 'Short now.', where: 'It moved on.' }),
    });
    expect([short.status, short.status === 200 ? '' : textOf(short)]).toEqual([200, '']);
  });
});

describe('the owner and the daemon’s own parts are never refused', () => {
  test('the owner writes a long premise, context and about', async () => {
    const made = await send(
      strict,
      'POST',
      '/v1/topics',
      human,
      topicBody({ title: 'Owner long', premise: long(412), context: long(300) }),
    );
    expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
    const id = (jsonBody(made) as { id: string }).id;
    const raised = await send(strict, 'POST', '/v1/agendas', human, {
      item: item(id, 'Owner long about', { about: long(300) }),
    });
    expect([raised.status, raised.status === 200 ? '' : textOf(raised)]).toEqual([200, '']);
    const put = await send(strict, 'PUT', `/v1/topics/${id}`, human, {
      etag: await etagOf('topics', id),
      topic: topicBody({ title: 'Owner long', premise: long(500), context: long(400) }).topic,
    });
    expect([put.status, put.status === 200 ? '' : textOf(put)]).toEqual([200, '']);
  });

  test('a part of the daemon that raises through the service gets its long premise and about in, as before (nobody would read a refusal at night)', async () => {
    // As Board, Loops, Warden, Logins and MCP raise: through the service as the plugin itself, never through a route.
    const made = await topics.createTopic(
      'vault',
      { topic: { title: 'Raised at night', premise: long(412), context: long(300), tabs: [] }, urgency: 1 },
      { requestId: 'hl-night-1' },
    );
    const read = await topics.readTopic(made.id, { existing: false });
    expect(read?.topic.premise).toBe(long(412));
    expect(read?.topic.context).toBe(long(300));
    const raised = await topics.createItem(
      'vault',
      { item: item(made.id, 'Raised at night too', { about: long(300) }) as never },
      { requestId: 'hl-night-2' },
    );
    expect(raised.id).toBeDefined();
  });
});
