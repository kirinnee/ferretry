import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/** Moves of an ask's version that write no version row (a later, a snooze wake, an archive, an answer): `n` of them. */
const moveVersion = async (id: string, n: number): Promise<void> => {
  const done = await rig.db().mutate({
    request: {
      caller: 'test',
      requestId: `move-${id}-${String(n)}-${String(Math.random())}`,
      digest: 'x',
      result: '{}',
    },
    statements: Array.from({ length: n }, () => ({
      sql: 'UPDATE asks SET version = version + 1 WHERE id = ?',
      params: [Number(id.slice(1))],
    })),
  });
  expect(done.ok).toBe(true);
};

const LEAD = 'f-lead';
const FAR = '2099-01-01T00:00:00.000Z';

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => void rig.published.changed.push(payload) },
    activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : { runningOn: async () => 0 })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (
  method: string,
  path: string,
  who: NonNullable<Parameters<typeof call>[0]>['headers'],
  body?: unknown,
) =>
  await call({
    method,
    path,
    query: [],
    headers: who,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = {
  title: 'Release 5',
  premise: 'We ship **5.0**.',
  context: '',
  tabs: [{ id: 'status', title: 'Status', type: 'status', body: 'On track' }],
};
const agenda = (topic: string, after = 'Nothing happens.') => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds: [{ action: { type: 'got-it' }, after }],
  links: { tasks: [], artifacts: [] },
});
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (path: string, who = human): Promise<any> => jsonBody(await send('GET', path, who));

describe('the previous stored version of a topic', () => {
  test('a topic written once has none: no `previous`, and its body is not found', async () => {
    const made = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as { id: string };
    expect((await read(`/v1/topics/${made.id}`)).previous).toBeUndefined();
    expect((await send('GET', `/v1/topics/${made.id}/previous`, human)).status).toBe(404);
  });

  test('a rewrite keeps the version it replaced, with its etag and time; the next one replaces it', async () => {
    const made = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as {
      id: string;
      etag: string;
    };
    const second = { ...TOPIC, tabs: [{ ...TOPIC.tabs[0], body: 'At risk' }] };
    const put = jsonBody(
      await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), { etag: made.etag, topic: second }),
    ) as {
      etag: string;
    };
    const now = await read(`/v1/topics/${made.id}`);
    expect(now.previous).toEqual({ etag: made.etag, at: expect.any(String) });
    expect(now.previous.etag).not.toBe(now.etag);
    const before = await read(`/v1/topics/${made.id}/previous`);
    expect(before).toMatchObject({ id: made.id, etag: made.etag, of: put.etag, topic: TOPIC });
    expect(before.at).toBe(now.previous.at);

    const third = { ...second, premise: 'We ship 5.0 on Monday.' };
    await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), { etag: put.etag, topic: third });
    expect(await read(`/v1/topics/${made.id}/previous`)).toMatchObject({ etag: put.etag, topic: second });
  });

  test('a rewrite that changes nothing keeps the older previous version', async () => {
    const made = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as {
      id: string;
      etag: string;
    };
    const second = { ...TOPIC, premise: 'Changed.' };
    const put = jsonBody(
      await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), { etag: made.etag, topic: second }),
    ) as {
      etag: string;
    };
    await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), { etag: put.etag, topic: second });
    expect((await read(`/v1/topics/${made.id}/previous`)).topic).toEqual({ ...TOPIC, pinned: [] });
  });

  test('an archive and the topic coming back move its version but never what is previous', async () => {
    const made = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as {
      id: string;
      etag: string;
    };
    await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), {
      etag: made.etag,
      topic: { ...TOPIC, premise: 'Two.' },
    });
    expect(await topics.archiveTopic(made.id as never, FAR)).toBe('archived');
    const archived = await read(`/v1/topics/${made.id}`);
    expect(archived.state).toBe('archived');
    expect(archived.previous.etag).toBe(made.etag);
    expect((await read(`/v1/topics/${made.id}/previous`)).topic).toEqual({ ...TOPIC, pinned: [] });
  });

  test('is only for a topic: an agenda, an old ask and an unknown id are not found', async () => {
    const topic = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as { id: string };
    const made = jsonBody(await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: agenda(topic.id) })) as {
      id: string;
    };
    expect((await send('GET', `/v1/topics/${made.id}/previous`, human)).status).toBe(404);
    expect((await send('GET', '/v1/topics/A999999/previous', human)).status).toBe(404);
    expect((await send('GET', '/v1/topics/nope/previous', human)).status).toBe(400);
  });
});

describe('the version a rewrite replaced is never pruned by the rewrite itself', () => {
  test('a topic: 25 moves of its version with no row between two rewrites, and the replaced version is still read', async () => {
    const made = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as {
      id: string;
      etag: string;
    };
    const second = { ...TOPIC, premise: 'Two.' };
    const put = jsonBody(
      await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), { etag: made.etag, topic: second }),
    ) as { etag: string };
    await moveVersion(made.id, 25);
    const moved = await read(`/v1/topics/${made.id}`);
    const third = { ...TOPIC, premise: 'Three.' };
    expect((await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), { etag: moved.etag, topic: third })).status).toBe(
      200,
    );
    const now = await read(`/v1/topics/${made.id}`);
    // The version it replaced is the one the first rewrite wrote (its own etag), not the moved one: the moves wrote no row.
    expect(now.previous).toEqual({ etag: put.etag, at: expect.any(String) });
    const before = await read(`/v1/topics/${made.id}/previous`);
    expect(before).toMatchObject({ etag: put.etag, of: now.etag, topic: second });
  });

  test('an agenda: the same, and twenty of its versions stay whole, the older ones keep their words', async () => {
    const topic = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as { id: string };
    const made = jsonBody(await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: agenda(topic.id) })) as {
      id: string;
      etag: string;
    };
    const first = jsonBody(
      await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
        etag: made.etag,
        agenda: agenda(topic.id, 'Second.'),
      }),
    ) as { etag: string };
    await moveVersion(made.id, 25);
    const moved = await read(`/v1/agendas/${made.id}`);
    expect(moved.etag).not.toBe(first.etag);
    await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: moved.etag,
      agenda: agenda(topic.id, 'Third.'),
    });
    const now = await read(`/v1/agendas/${made.id}`);
    expect(now.previous.etag).toBe(first.etag);
    expect((await read(`/v1/agendas/${made.id}/previous`)).agenda.rounds[0].after).toBe('Second.');

    let etag = now.etag as string;
    for (let n = 0; n < 25; n += 1) {
      const put = jsonBody(
        await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
          etag,
          agenda: agenda(topic.id, `Round ${String(n)}.`),
        }),
      ) as { etag: string };
      etag = put.etag;
    }
    const rows = await rig
      .db()
      .read<{ whole: number }>(
        "SELECT json_type(content_json, '$.said') IS NULL AS whole FROM ask_versions WHERE ask_id = ? ORDER BY v",
        [Number(made.id.slice(1))],
      );
    if (!rows.ok) throw rows.error;
    expect(rows.value.filter(row => row.whole === 1)).toHaveLength(20);
    // Made once and written 27 times: none of what it said is gone.
    expect(rows.value).toHaveLength(28);
    expect((await read(`/v1/agendas/${made.id}/previous`)).agenda.rounds[0].after).toBe('Round 23.');
  });
});

describe('the previous stored version of an agenda', () => {
  test('is the version a rewrite replaced, with its rounds as they stood and the topic it is on', async () => {
    const topic = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as { id: string };
    const made = jsonBody(await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: agenda(topic.id) })) as {
      id: string;
      etag: string;
    };
    expect((await read(`/v1/agendas/${made.id}`)).previous).toBeUndefined();
    expect((await send('GET', `/v1/agendas/${made.id}/previous`, human)).status).toBe(404);
    const put = jsonBody(
      await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
        etag: made.etag,
        agenda: agenda(topic.id, 'Now it ships.'),
      }),
    ) as { etag: string };
    const now = await read(`/v1/agendas/${made.id}`);
    expect(now.previous).toEqual({ etag: made.etag, at: expect.any(String) });
    const before = await read(`/v1/agendas/${made.id}/previous`);
    expect(before).toMatchObject({ id: made.id, etag: made.etag, of: put.etag });
    expect(before.agenda).toMatchObject({
      title: 'Spec ready',
      topic: topic.id,
      premise: 'The spec is done.',
      whereWeAre: 'Waiting on you.',
      rounds: [{ after: 'Nothing happens.' }],
    });
  });

  test('is only for an agenda: a topic and an unknown id are not found', async () => {
    const topic = jsonBody(
      await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } }),
    ) as { id: string };
    expect((await send('GET', `/v1/agendas/${topic.id}/previous`, human)).status).toBe(404);
    expect((await send('GET', '/v1/agendas/A999999/previous', human)).status).toBe(404);
  });
});
