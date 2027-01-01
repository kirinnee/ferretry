import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * The limit of a header (160 characters, one line) is held where a FERRET writes: the topic routes, for a topic's `premise` and
 * `context`, refused 400 `invalid` before anything is stored, with ONE sentence that names every part that is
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
/** What a write says under what it did. */
const hintOf = (response: Awaited<ReturnType<typeof send>>): string =>
  String((jsonBody(response) as { hint?: string }).hint ?? '');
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
  test('with a premise over 160 characters: written whole, and the ferret is told what would read better', async () => {
    const lead = agentIn('f-hl-1');
    const made = await send(strict, 'POST', '/v1/topics', lead, topicBody({ title: 'Too wordy', premise: long(412) }));
    expect([made.status, hintOf(made)]).toEqual([200, PREMISE_SENTENCE]);
    const { id } = jsonBody(made) as { id: string };
    expect(textOf(await send(strict, 'GET', `/v1/topics/${id}`, human))).toContain(long(412));
  });

  test('names premise AND context in ONE line, and it says what to do', async () => {
    const made = await send(
      strict,
      'POST',
      '/v1/topics',
      agentIn('f-hl-2'),
      topicBody({ title: 'Two long ones', premise: long(412), context: long(400) }),
    );
    expect(made.status).toBe(200);
    const words = hintOf(made);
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

  test('rewritten with a premise over 160 characters: written, and told; shortened, nothing is said', async () => {
    const lead = agentIn('f-hl-4');
    const made = await send(lax, 'POST', '/v1/topics', lead, topicBody({ title: 'Old and long', premise: long(412) }));
    expect(made.status).toBe(200);
    const id = (jsonBody(made) as { id: string }).id;
    // It reads, lists and is read by the lead as it was stored.
    expect(textOf(await send(strict, 'GET', `/v1/topics/${id}`, lead))).toContain(long(412));
    const put = async (premise: string) =>
      await send(strict, 'PUT', `/v1/topics/${id}`, lead, {
        etag: await etagOf('topics', id),
        topic: topicBody({ title: 'Old and long', premise }).topic,
      });
    const again = await put(long(412, 'y'));
    expect([again.status, hintOf(again)]).toEqual([200, PREMISE_SENTENCE]);
    expect(textOf(await send(strict, 'GET', `/v1/topics/${id}`, lead))).toContain(long(412, 'y'));
    const short = await put('Short now.');
    expect([short.status, hintOf(short)]).toEqual([200, '']);
  });

  test('a premise on two lines is told too (one line)', async () => {
    const made = await send(
      strict,
      'POST',
      '/v1/topics',
      agentIn('f-hl-5'),
      topicBody({ title: 'Two lines', premise: 'First line.\nSecond line.' }),
    );
    expect([made.status, hintOf(made)]).toEqual([
      200,
      'premise is 2 lines: a header of one short line (160 at most); put the rest on a page (tabs)',
    ]);
  });
});

describe('an item is written by a ferret', () => {
  test('over the tabs stand up to three cards: what does not fit there stands in the text, and no word of it is lost', async () => {
    const lead = agentIn('f-hl-6');
    const topic = await topicOf(lead, 'Items here');
    const line = (text: string) => ({ label: 'You wanted', text });
    for (const [title, overview, cards, inText] of [
      ['A long card', [line(long(241))], 0, `**You wanted:** ${long(241)}`],
      [
        'Four cards',
        Array.from({ length: 4 }, (_, at) => ({ label: `Line ${String(at)}`, text: `Short ${String(at)}.` })),
        3,
        '**Line 3:** Short 3.',
      ],
      ['No card', [], 0, ''],
      [
        'A long name',
        [{ label: 'A label that is far too long', text: 'Short.' }],
        0,
        '**A label that is far too long:** Short.',
      ],
    ] as const) {
      const made = await send(strict, 'POST', '/v1/agendas', lead, { item: { ...item(topic, title), overview } });
      expect([title, made.status]).toEqual([title, 200]);
      const { id } = jsonBody(made) as { id: string };
      const { page, agenda } = jsonBody(await send(strict, 'GET', `/v1/agendas/${id}`, human)) as {
        page: { overview?: unknown[] };
        agenda: { whereWeAre: string };
      };
      expect([title, page.overview?.length ?? 0]).toEqual([title, cards]);
      expect(agenda.whereWeAre).toContain(inText);
      expect(agenda.whereWeAre).toEndWith('Press Got it.');
      expect(hintOf(made).includes('of overview stand')).toBe(inText !== '');
    }
    const made = await send(strict, 'POST', '/v1/agendas', lead, {
      item: item(topic, 'Exactly 240', { about: long(240) }),
    });
    expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
  });
});

describe('the owner and the daemon’s own parts are never refused', () => {
  test('the owner writes a long premise and context', async () => {
    const made = await send(
      strict,
      'POST',
      '/v1/topics',
      human,
      topicBody({ title: 'Owner long', premise: long(412), context: long(300) }),
    );
    expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
    const id = (jsonBody(made) as { id: string }).id;
    const put = await send(strict, 'PUT', `/v1/topics/${id}`, human, {
      etag: await etagOf('topics', id),
      topic: topicBody({ title: 'Owner long', premise: long(500), context: long(400) }).topic,
    });
    expect([put.status, put.status === 200 ? '' : textOf(put)]).toEqual([200, '']);
  });

  test('a part of the daemon that raises through the service gets its long premise in, as before (nobody would read a refusal at night)', async () => {
    // As Board, Loops, Warden, Logins and MCP raise: through the service as the plugin itself, never through a route.
    const made = await topics.createTopic(
      'vault',
      { topic: { title: 'Raised at night', premise: long(412), context: long(300), tabs: [] }, urgency: 1 },
      { requestId: 'hl-night-1' },
    );
    const read = await topics.readTopic(made.id, { existing: false });
    expect(read?.topic.premise).toBe(long(412));
    expect(read?.topic.context).toBe(long(300));
  });
});
