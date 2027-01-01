import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TopicActivitySource, WatchActivitySource } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { MAX_OPEN_PER_FERRET } from '../../../../daemon/lib/store/statements.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, device, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const OTHER = 'f-other';
const FAR = '2099-01-01T00:00:00.000Z';

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
const activity = new Map<string, TopicActivitySource | WatchActivitySource | 'unavailable'>();
const counting = (n: number): TopicActivitySource => ({ runningOn: async () => n });

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => void rig.published.changed.push(payload) },
    // Loops has no watch unless a test says so; the board answers only when a test sets it.
    activity: ((key: string) =>
      activity.get(key) ?? (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (
  method: string,
  path: string,
  who: NonNullable<Parameters<typeof call>[0]>['headers'],
  body?: unknown,
  extra: Record<string, string> = {},
) =>
  await call({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
    headers: who === undefined ? undefined : { ...(who as object), ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = {
  title: 'Release 5',
  premise: 'We ship **5.0**.',
  context: 'The freeze is Monday.',
  tabs: [{ id: 'status', title: 'Status', type: 'status', body: 'On track' }],
};
const agendaBody = (
  topic: string,
  rounds: unknown[] = [{ action: { type: 'got-it' }, after: 'Nothing happens; it is closed.' }],
) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds,
  links: { tasks: ['F12'], artifacts: [{ kind: 'spec', title: 'Spec', ref: 'docs/spec.md' }] },
});
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'now', label: 'Ship now' },
    { id: 'monday', label: 'Ship Monday' },
  ],
  recommended: 'monday',
  why: 'Friday deploys are risky.',
};

const makeTopic = async (who = agentIn(LEAD), topic: object = TOPIC): Promise<{ id: string; etag: string }> => {
  const made = await send('POST', '/v1/topics', who, { topic, newItem: { reason: 'fixture' } });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return jsonBody(made) as { id: string; etag: string };
};
const makeAgenda = async (
  topic: string,
  rounds?: unknown[],
  who = agentIn(LEAD),
): Promise<{ id: string; etag: string }> => {
  const made = await send('POST', '/v1/agendas', who, { agenda: agendaBody(topic, rounds) });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return jsonBody(made) as { id: string; etag: string };
};
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readAgenda = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as any;
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readTopic = async (id: string) => jsonBody(await send('GET', `/v1/topics/${id}`, human)) as any;

describe('a topic', () => {
  test('is created, read with its tabs and listed; it is nobody’s turn', async () => {
    const made = await makeTopic();
    expect(made.etag).toBe(`${made.id}.v1`);
    const read = await readTopic(made.id);
    expect(read).toMatchObject({ id: made.id, state: 'open', lead: LEAD, topic: TOPIC, agendas: [] });
    const list = jsonBody(await send('GET', '/v1/topics', human)) as {
      rows: { id: string; type: string; waiting: string }[];
    };
    expect(list.rows.find(row => row.id === made.id)).toMatchObject({ type: 'topic', waiting: 'ferret' });
    const archived = jsonBody(await send('GET', '/v1/topics?state=archived&limit=5', human)) as { rows: unknown[] };
    expect(archived.rows).toEqual([]);
    expect((await send('GET', '/v1/topics?cursor=nonsense', human)).status).toBe(400);
  });

  test('is created once per request id; another payload under it is refused', async () => {
    const id = crypto.randomUUID();
    const first = await send(
      'POST',
      '/v1/topics',
      agentIn(LEAD),
      { topic: TOPIC, newItem: { reason: 'fixture' } },
      { 'x-fy-request-id': id },
    );
    const again = await send(
      'POST',
      '/v1/topics',
      agentIn(LEAD),
      { topic: TOPIC, newItem: { reason: 'fixture' } },
      { 'x-fy-request-id': id },
    );
    expect(jsonBody(again)).toEqual(jsonBody(first));
    const other = await send(
      'POST',
      '/v1/topics',
      agentIn(LEAD),
      { topic: { ...TOPIC, title: 'Other' } },
      { 'x-fy-request-id': id },
    );
    expect(other.status).toBe(409);
  });

  test('refuses what is not a valid topic, and a missing or unknown one is not found', async () => {
    expect(
      (await send('POST', '/v1/topics', human, { topic: { title: 't', premise: 'p', tabs: [], type: 'x' } })).status,
    ).toBe(400);
    expect((await send('GET', '/v1/topics/A999999', human)).status).toBe(404);
    expect((await send('GET', '/v1/topics/nope', human)).status).toBe(400);
  });

  test('is written whole with the etag it was read at: stale is refused, the same words are no change', async () => {
    const { id, etag } = await makeTopic();
    const next = { ...TOPIC, premise: 'We ship 5.0 on Monday.', tabs: [] };
    const stale = await send('PUT', `/v1/topics/${id}`, agentIn(LEAD), { etag: `${id}.v9`, topic: next });
    expect(stale.status).toBe(409);
    const done = await send('PUT', `/v1/topics/${id}`, agentIn(LEAD), { etag, topic: next });
    expect(jsonBody(done)).toEqual({ etag: `${id}.v2`, changed: true });
    // the same document again, with the OLD etag: nothing to write
    const same = await send('PUT', `/v1/topics/${id}`, agentIn(LEAD), { etag, topic: next });
    expect(jsonBody(same)).toEqual({ etag: `${id}.v2`, changed: false });
    expect((await readTopic(id)).topic.premise).toBe('We ship 5.0 on Monday.');
    // the old premise is kept for the Log
    const old = await rig.service().versionContent(id, 1);
    expect(old?.content.why).toBe('We ship **5.0**.');
  });

  test('is replaced by its owner or its raiser, and by nobody else', async () => {
    const { id, etag } = await makeTopic();
    const next = { ...TOPIC, premise: 'changed' };
    expect((await send('PUT', `/v1/topics/${id}`, agentIn(OTHER), { etag, topic: next })).status).toBe(403);
    expect((await send('PUT', `/v1/topics/${id}`, device(), { etag, topic: next })).status).toBe(200);
    expect(
      (await send('PUT', `/v1/topics/${(await makeTopic()).id}`, human, { etag: 'A1.v1', topic: next })).status,
    ).toBe(409);
  });

  test('is not an agenda, and an agenda is not a topic', async () => {
    const topic = await makeTopic();
    const agenda = await makeAgenda(topic.id);
    expect((await send('GET', `/v1/topics/${agenda.id}`, human)).status).toBe(404);
    expect((await send('GET', `/v1/agendas/${topic.id}`, human)).status).toBe(404);
    expect((await send('PUT', `/v1/topics/${agenda.id}`, human, { etag: agenda.etag, topic: TOPIC })).status).toBe(404);
  });

  test('written by a plugin as itself, it is a daemon topic with no lead', async () => {
    const made = await topics.createTopic('vault', { topic: { ...TOPIC, tabs: [] }, urgency: 1 }, { requestId: 'p1' });
    const read = await topics.readTopic(made.id, { existing: false });
    expect(read?.lead).toBeUndefined();
    const agenda = await topics.createAgenda(
      'vault',
      { agenda: { ...agendaBody(made.id), links: { tasks: [], artifacts: [] }, context: '' } as never, urgency: 1 },
      { requestId: 'p2' },
    );
    expect(agenda.id).toBeDefined();
    const stranger = await topics
      .createAgenda('asks', { agenda: agendaBody(made.id) as never, urgency: 1 }, { requestId: 'p3', by: 'f-stranger' })
      .catch((error: Error) => error.message);
    expect(stranger).toContain('neither the owner nor the lead');
  });
});

describe('an agenda', () => {
  test('names its topic, is raised on a topic that exists and read with its action', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const read = await readAgenda(made.id);
    expect(read).toMatchObject({
      id: made.id,
      topic: topic.id,
      state: 'open',
      waiting: 'owner',
      lead: LEAD,
      action: { type: 'got-it' },
      agenda: { premise: 'The spec is done.', links: { tasks: ['F12'] } },
    });
    expect(read.agenda.rounds).toHaveLength(1);
    const listed = jsonBody(await send('GET', `/v1/agendas?topic=${topic.id}`, agentIn(LEAD))) as {
      agendas: { id: string; action: string }[];
    };
    expect(listed.agendas).toMatchObject([{ id: made.id, action: 'got-it' }]);
    const open = jsonBody(await send('GET', `/v1/agendas?topic=${topic.id}&state=answered`, human)) as {
      agendas: unknown[];
    };
    expect(open.agendas).toEqual([]);
    expect((await readTopic(topic.id)).agendas).toMatchObject([{ id: made.id, state: 'open' }]);
  });

  test('refuses a topic that is missing or not a topic, and a write by someone who is not its lead', async () => {
    const topic = await makeTopic();
    expect((await send('POST', '/v1/agendas', human, { agenda: agendaBody('A999999') })).status).toBe(400);
    const other = await makeAgenda(topic.id);
    expect((await send('POST', '/v1/agendas', human, { agenda: agendaBody(other.id) })).status).toBe(400);
    expect((await send('POST', '/v1/agendas', agentIn(OTHER), { agenda: agendaBody(topic.id) })).status).toBe(403);
    expect((await send('POST', '/v1/agendas', human, { agenda: agendaBody(topic.id) })).status).toBe(200);
    // a new agenda has one round, and a choice without options is not an action; one without advice is
    const two = [
      { action: { type: 'got-it' }, after: 'a' },
      { action: { type: 'got-it' }, after: 'b' },
    ];
    expect((await send('POST', '/v1/agendas', human, { agenda: agendaBody(topic.id, two) })).status).toBe(400);
    const bad = [{ action: { type: 'choice' }, after: 'a' }];
    expect((await send('POST', '/v1/agendas', human, { agenda: agendaBody(topic.id, bad) })).status).toBe(400);
    const bare = [{ action: { type: 'choice', options: CHOICE.options }, after: 'a' }];
    expect((await send('POST', '/v1/agendas', human, { agenda: agendaBody(topic.id, bare) })).status).toBe(200);
  });

  test('is capped for its ferret like any open ask, unlike a topic', async () => {
    const topic = await makeTopic(agentIn('f-cap'));
    for (let i = 0; i < MAX_OPEN_PER_FERRET; i += 1) await makeAgenda(topic.id, undefined, agentIn('f-cap'));
    const over = await send('POST', '/v1/agendas', agentIn('f-cap'), { agenda: agendaBody(topic.id) });
    expect(over.status).toBe(409);
    expect((await send('POST', '/v1/topics', agentIn('f-cap'), { topic: TOPIC })).status).toBe(200);
  }, 60_000);

  test('is answered by the owner once, and only with a reply that fits its action', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'The release goes out then.' }]);
    const answer = (
      who: NonNullable<Parameters<typeof call>[0]>['headers'],
      reply: unknown,
      etag = made.etag,
      extra: Record<string, string> = {},
    ) => send('POST', `/v1/agendas/${made.id}/answer`, who, { etag, reply }, extra);
    expect((await answer(human, { type: 'got-it' })).status).toBe(400);
    expect((await answer(human, { type: 'choice', choice: 'zzz' })).status).toBe(400);
    expect((await answer(human, { type: 'choice', choice: 'now' }, `${made.id}.v9`)).status).toBe(409);
    expect((await answer(agentIn(LEAD), { type: 'choice', choice: 'now' })).status).toBe(403);
    const id = crypto.randomUUID();
    expect(
      (await answer(human, { type: 'choice', choice: 'monday', text: 'agreed' }, made.etag, { 'x-fy-request-id': id }))
        .status,
    ).toBe(200);
    // the same request again is the same answer, applied once
    expect(
      (await answer(human, { type: 'choice', choice: 'monday', text: 'agreed' }, made.etag, { 'x-fy-request-id': id }))
        .status,
    ).toBe(200);
    const read = await readAgenda(made.id);
    expect(read.state).toBe('answered');
    expect(read.agenda.rounds[0].reply).toMatchObject({
      by: 'host',
      answer: { effect: 'choose', choice: 'monday', text: 'agreed' },
    });
    // a second, different answer is refused: the round is closed
    expect((await answer(human, { type: 'choice', choice: 'now' }, `${made.id}.v2`)).status).toBe(409);
  });

  test('takes a form’s values and a got-it', async () => {
    const topic = await makeTopic();
    const form = { type: 'form', fields: [{ id: 'region', type: 'text', label: 'Region' }] };
    const asked = await makeAgenda(topic.id, [{ action: form, after: 'We deploy there.' }]);
    // nothing is required (&F922): a form with no value is a form left empty, and it is answered
    const empty = await makeAgenda(topic.id, [{ action: form, after: 'We deploy there.' }]);
    expect(
      (
        await send('POST', `/v1/agendas/${empty.id}/answer`, human, {
          etag: empty.etag,
          reply: { type: 'form', values: {} },
        })
      ).status,
    ).toBe(200);
    expect((await readAgenda(empty.id)).agenda.rounds[0].reply.answer.values).toEqual({});
    expect(
      (
        await send('POST', `/v1/agendas/${asked.id}/answer`, human, {
          etag: asked.etag,
          reply: { type: 'form', values: { region: 'eu' } },
        })
      ).status,
    ).toBe(200);
    expect((await readAgenda(asked.id)).agenda.rounds[0].reply.answer.values).toEqual({ region: 'eu' });
    const noted = await makeAgenda(topic.id);
    expect(
      (await send('POST', `/v1/agendas/${noted.id}/answer`, device(), { etag: noted.etag, reply: { type: 'got-it' } }))
        .status,
    ).toBe(200);
  });

  test('one send takes the fields and the words of the message box: both are stored, and the ferret reads both', async () => {
    const topic = await makeTopic();
    const form = {
      type: 'form',
      fields: [
        { id: 'region', type: 'text', label: 'Region' },
        { id: 'size', type: 'text', label: 'Size' },
        { id: 'colour', type: 'text', label: 'Colour' },
      ],
    };
    const made = await makeAgenda(topic.id, [{ action: form, after: 'We deploy there.' }]);
    const reply = {
      type: 'form',
      values: { region: 'eu', size: 'small' },
      fromBefore: ['size'],
      text: 'Ask me before Friday.',
    };
    // a field called "from before" that holds nothing is refused, and so is one the form does not have
    for (const fromBefore of [['colour'], ['weight']])
      expect(
        (
          await send('POST', `/v1/agendas/${made.id}/answer`, human, {
            etag: made.etag,
            reply: { ...reply, fromBefore },
          })
        ).status,
      ).toBe(400);
    expect((await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: made.etag, reply })).status).toBe(200);
    expect((await readAgenda(made.id)).agenda.rounds[0].reply.answer).toMatchObject({
      effect: 'done',
      values: { region: 'eu', size: 'small' },
      fromBefore: ['size'],
      text: 'Ask me before Friday.',
    });
    const queued = await rig
      .db()
      .read<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver' LIMIT 50");
    const told = (queued.ok ? queued.value : [])
      .map(row => (JSON.parse(row.payload) as { text: string }).text)
      .find(text => text.includes(`^${made.id} `));
    expect(told?.split('\n').slice(1)).toEqual([
      '1. Region: eu',
      '2. Size: small',
      '3. Colour: (skipped)',
      'From an earlier round, not touched now: Size',
      'In the message box: Ask me before Friday.',
      '',
      'What you asked: Region',
      'What you asked: Size',
      'What you asked: Colour',
    ]);
  });

  test('words beside a form or a Got it that a part of the machine asked are refused, never dropped unseen', async () => {
    const topic = await makeTopic();
    const form = { type: 'form', fields: [{ id: 'region', type: 'text', label: 'Region' }] };
    for (const [action, reply] of [
      [form, { type: 'form', values: { region: 'eu' } }],
      [{ type: 'got-it' }, { type: 'got-it' }],
    ] as const) {
      const made = await makeAgenda(topic.id, [{ action, after: 'It goes on.' }]);
      await rig.db().mutate({
        request: { caller: 'test', requestId: `by-the-machine-${made.id}`, digest: 'x', result: '{}' },
        statements: [{ sql: "UPDATE asks SET raised_by = 'daemon' WHERE id = ?", params: [Number(made.id.slice(1))] }],
      });
      const answer = async (body: object) =>
        await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: made.etag, reply: body });
      const refused = await answer({ ...reply, text: 'And this.' });
      expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining('send it without')]);
      expect((await answer(reply)).status).toBe(200);
    }
  });

  test('a later round is the snooze: it parks the agenda until then', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: { type: 'later' }, after: 'It comes back then.' }]);
    expect(
      (await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: made.etag, reply: { type: 'got-it' } }))
        .status,
    ).toBe(400);
    expect(
      (
        await send('POST', `/v1/agendas/${made.id}/answer`, human, {
          etag: made.etag,
          reply: { type: 'later', until: FAR },
        })
      ).status,
    ).toBe(200);
    expect(await readAgenda(made.id)).toMatchObject({ state: 'open', waiting: 'snoozed' });
  });

  test('an answer to an agenda that is not there, or not an agenda, is not found', async () => {
    const topic = await makeTopic();
    const reply = { etag: 'A1.v1', reply: { type: 'got-it' } };
    expect((await send('POST', '/v1/agendas/A999999/answer', human, reply)).status).toBe(404);
    expect((await send('POST', `/v1/agendas/${topic.id}/answer`, human, reply)).status).toBe(404);
  });

  describe('its thread', () => {
    test('is rewritten in place while it waits and cannot grow or lose a round', async () => {
      const topic = await makeTopic();
      const made = await makeAgenda(topic.id);
      const put = (etag: string, agenda: unknown, who = agentIn(LEAD)) =>
        send('PUT', `/v1/agendas/${made.id}`, who, { etag, agenda });
      const rewritten = agendaBody(topic.id, [{ action: CHOICE, after: 'The release goes out.' }]);
      const done = jsonBody(await put(made.etag, rewritten));
      expect(done).toEqual({ etag: `${made.id}.v2`, changed: true });
      expect((await readAgenda(made.id)).action).toMatchObject({ type: 'choice', recommended: 'monday' });
      const grown = agendaBody(topic.id, [
        { action: CHOICE, after: 'a' },
        { action: CHOICE, after: 'b' },
      ]);
      expect((await put(`${made.id}.v2`, grown)).status).toBe(400);
      expect((await put(`${made.id}.v1`, rewritten)).body).toContain('"changed":false');
      expect((await put(`${made.id}.v1`, { ...rewritten, premise: 'newer words' })).status).toBe(409);
      expect((await put(`${made.id}.v2`, { ...rewritten, premise: 'newer words' }, agentIn(OTHER))).status).toBe(403);
      expect((await put(`${made.id}.v2`, { ...rewritten, topic: 'A1' })).status).toBe(400);
    });

    test('moves on after the reply: the answered round is frozen with it, and a Got it leaves the agenda asleep', async () => {
      const topic = await makeTopic();
      const first = [{ action: CHOICE, after: 'Then it ships.' }];
      const made = await makeAgenda(topic.id, first);
      expect(
        (
          await send('POST', `/v1/agendas/${made.id}/answer`, human, {
            etag: made.etag,
            reply: { type: 'choice', choice: 'now' },
          })
        ).status,
      ).toBe(200);
      const answered = await readAgenda(made.id);
      const next = [...first, { action: { type: 'got-it' }, after: 'It is done.' }];
      const put = (etag: string, rounds: unknown[]) =>
        send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag, agenda: agendaBody(topic.id, rounds) });
      // an edit of the answered round is refused, and so are two new rounds at once
      expect((await put(answered.etag, [{ action: { type: 'got-it' }, after: 'edited' }, next[1]])).status).toBe(400);
      expect((await put(answered.etag, [...next, next[1]])).status).toBe(400);
      expect(jsonBody(await put(answered.etag, next))).toMatchObject({ changed: true });
      const moved = await readAgenda(made.id);
      expect(moved).toMatchObject({ state: 'open', waiting: 'ferret', action: { type: 'got-it' } });
      expect(moved.agenda.rounds[0].reply).toMatchObject({ answer: { effect: 'choose', choice: 'now' } });
      expect(moved.agenda.rounds[1].reply).toBeUndefined();
      // the new round is answered in its turn
      expect(
        (await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: moved.etag, reply: { type: 'got-it' } }))
          .status,
      ).toBe(200);
      // an answered agenda written again as it stands is no write at all
      const done = await readAgenda(made.id);
      const edited = jsonBody(
        await put(
          done.etag,
          next.map(round => round),
        ),
      );
      expect(edited.changed).toBe(false);
    });

    test('once answered, its words and links are what the owner saw: it changes only by adding the next round', async () => {
      const topic = await makeTopic();
      const first = [{ action: CHOICE, after: 'Then it ships.' }];
      const made = await makeAgenda(topic.id, first);
      await send('POST', `/v1/agendas/${made.id}/answer`, human, {
        etag: made.etag,
        reply: { type: 'choice', choice: 'now' },
      });
      const answered = await readAgenda(made.id);
      const put = (agenda: object, etag = answered.etag) =>
        send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag, agenda });
      const same = agendaBody(topic.id, first);
      for (const change of [
        { title: 'Spec ready, but wider' },
        { premise: 'other words' },
        { context: 'other context' },
        { links: { tasks: ['F12', 'F13'], artifacts: same.links.artifacts } },
        { links: { tasks: ['F12'], artifacts: [] } },
      ]) {
        const refused = await put({ ...same, ...change });
        expect([refused.status, refused.body]).toEqual([
          409,
          expect.stringContaining('answered as it stood: add a round to change it'),
        ]);
      }
      // the words the owner saw are still there, and still answered
      expect(await readAgenda(made.id)).toMatchObject({ etag: answered.etag, closedAs: 'answered' });
      // adding the next round may change them (and reopens it: nothing that reads the yes holds until the owner answers again)
      const next = [...first, { action: { type: 'got-it' }, after: 'It is done.' }];
      const moved = await put({ ...agendaBody(topic.id, next), title: 'Spec ready, but wider' });
      expect(jsonBody(moved)).toMatchObject({ changed: true });
      expect(await readAgenda(made.id)).toMatchObject({ state: 'open', waiting: 'ferret' });
      expect((await readAgenda(made.id)).closedAs).toBeUndefined();
    });

    test('is closed once dismissed', async () => {
      const topic = await makeTopic();
      const made = await makeAgenda(topic.id);
      await rig
        .service()
        .view('asks')
        .close(made.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-1', by: 'host' });
      const put = await send('PUT', `/v1/agendas/${made.id}`, human, {
        etag: `${made.id}.v2`,
        agenda: agendaBody(topic.id),
      });
      expect(put.status).toBe(409);
      expect(put.body).toContain('dismissed');
    });
  });
});

describe('pruning', () => {
  const prune = async (id: string) => await topics.archiveTopic(id, '2999-01-01T00:00:00.000Z');

  test('lists a topic only when no agenda is open and the last one closed before the cutoff', async () => {
    const topic = await makeTopic();
    expect((await topics.dueTopics('2000-01-01T00:00:00.000Z', 500)).map(row => row.id)).not.toContain(topic.id);
    expect((await topics.dueTopics('2999-01-01T00:00:00.000Z', 500)).map(row => row.id)).toContain(topic.id);
    const agenda = await makeAgenda(topic.id);
    expect((await topics.dueTopics('2999-01-01T00:00:00.000Z', 500)).map(row => row.id)).not.toContain(topic.id);
    await send('POST', `/v1/agendas/${agenda.id}/answer`, human, { etag: agenda.etag, reply: { type: 'got-it' } });
    const due = (await topics.dueTopics('2999-01-01T00:00:00.000Z', 500)).find(row => row.id === topic.id);
    expect(due?.at).toBe((await rig.service().show(agenda.id as never))?.closedAt as string);
    expect((await topics.dueTopics('2000-01-01T00:00:00.000Z', 500)).map(row => row.id)).not.toContain(topic.id);
  });

  test('keeps a topic while a task runs on it, or the board cannot say', async () => {
    const topic = await makeTopic();
    activity.clear();
    expect(await prune(topic.id)).toBe('in_use');
    activity.set('board', counting(2));
    expect(await prune(topic.id)).toBe('in_use');
    activity.set('board', counting(0));
    // an open agenda keeps it too, even when the board is quiet
    const agenda = await makeAgenda(topic.id);
    expect(await prune(topic.id)).toBe('in_use');
    await send('POST', `/v1/agendas/${agenda.id}/answer`, human, { etag: agenda.etag, reply: { type: 'got-it' } });
    expect(await prune(topic.id)).toBe('archived');
  });

  test('archives to the Log: still readable, a new agenda or a write brings it back', async () => {
    activity.clear();
    activity.set('board', counting(0));
    const topic = await makeTopic();
    expect(await prune(topic.id)).toBe('archived');
    expect(await prune(topic.id)).toBe('already');
    expect(await readTopic(topic.id)).toMatchObject({ state: 'archived', topic: { title: 'Release 5' } });
    const archived = jsonBody(await send('GET', '/v1/topics?state=archived', human)) as { rows: { id: string }[] };
    expect(archived.rows.map(row => row.id)).toContain(topic.id);
    const read = await readTopic(topic.id);
    expect((await send('PUT', `/v1/topics/${topic.id}`, agentIn(LEAD), { etag: read.etag, topic: TOPIC })).status).toBe(
      200,
    );
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    expect((await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: agendaBody(topic.id) })).status).toBe(200);
  });

  test('a topic the owner wrote is kept while a task runs on it: the board is asked by the ask id, whoever wrote it', async () => {
    activity.clear();
    const asked: string[] = [];
    activity.set('board', {
      runningOn: async id => {
        asked.push(id);
        return 9;
      },
    });
    const topic = await makeTopic(human);
    expect(await prune(topic.id)).toBe('in_use');
    expect(asked).toEqual([topic.id]);
  });

  test('knows what is not a topic', async () => {
    const topic = await makeTopic();
    const agenda = await makeAgenda(topic.id);
    expect(await prune('A999999')).toBe('gone');
    expect(await prune('nope')).toBe('gone');
    expect(await prune(agenda.id)).toBe('gone');
    expect(await topics.isTopic(topic.id)).toBe(true);
    expect(await topics.isTopic(agenda.id)).toBe(false);
    expect(await topics.isTopic('nope')).toBe(false);
  });

  test('a board that fails to count keeps the topic', async () => {
    activity.clear();
    activity.set('board', {
      runningOn: async () => {
        throw new Error('the board is down');
      },
    });
    const topic = await makeTopic();
    expect(await prune(topic.id)).toBe('in_use');
  });

  test('a topic that gained an agenda after the board answered is not archived', async () => {
    activity.clear();
    activity.set('board', {
      runningOn: async topic => {
        await makeAgenda(topic);
        return 0;
      },
    });
    const topic = await makeTopic();
    expect(await prune(topic.id)).toBe('in_use');
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
  });
});

describe('what already exists', () => {
  test('every existing ask reads as an agenda that is its own topic, for the owner', async () => {
    const asks = rig.service().view('plugin-old');
    const old = await asks.raise(
      {
        kind: 'choice',
        title: 'Which region?',
        why: 'We must pick one.',
        recommendation: 'Use eu',
        options: [{ label: 'eu', description: 'close' }, { label: 'us' }],
        about: { kind: 'task', ref: 'F7' },
        tabs: [{ name: 'Where we are', body: 'two regions' }],
        raisedBy: 'daemon',
      },
      { requestId: 'old-1' },
    );
    const read = await readAgenda(old);
    expect(read).toMatchObject({
      id: old,
      topic: old,
      action: { type: 'choice', recommended: 'option-1', why: 'Use eu' },
      agenda: { premise: 'We must pick one.', links: { tasks: ['F7'], artifacts: [] } },
    });
    const topic = await readTopic(old);
    expect(topic).toMatchObject({
      topic: {
        premise: 'We must pick one.',
        tabs: [{ id: 'where-we-are', title: 'Where we are', type: 'tab', body: 'two regions' }],
      },
      agendas: [{ id: old, state: 'open', action: 'choice' }],
    });
    // a ferret does not read old items through these routes
    expect((await send('GET', `/v1/agendas/${old}`, agentIn(LEAD))).status).toBe(404);
    expect((await send('GET', `/v1/topics/${old}`, agentIn(LEAD))).status).toBe(404);
  });

  test('the old per-ferret board holds neither object', async () => {
    const topic = await makeTopic(agentIn('f-board'));
    await makeAgenda(topic.id, undefined, agentIn('f-board'));
    const board = await rig.service().board('f-board', 10);
    expect([...board.open, ...board.closed]).toEqual([]);
  });

  test('an old item written through the new verbs is refused, not corrupted', async () => {
    const old = await rig
      .service()
      .view('plugin-old')
      .raise({ kind: 'notice', title: 'n', why: 'w', raisedBy: 'daemon' }, { requestId: 'old-2' });
    expect(
      (await send('PUT', `/v1/agendas/${old}`, human, { etag: `${old}.v1`, agenda: agendaBody('A1') })).status,
    ).toBe(404);
    const topic = await makeTopic();
    await rig.db().mutate({
      request: { caller: 'test', requestId: 'drop-doc', digest: 'x', result: '{}' },
      statements: [{ sql: 'DELETE FROM ask_objects WHERE ask_id = ?', params: [Number(topic.id.slice(1))] }],
    });
    expect((await send('GET', `/v1/topics/${topic.id}`, human)).status).toBe(400);
  });

  test('a ferret asking for agendas without a topic is told to name one', async () => {
    expect((await send('GET', '/v1/agendas', human)).status).toBe(400);
    expect((await send('GET', '/v1/agendas?topic=nope', human)).status).toBe(400);
  });
});

test('topic autonomy and pins are the owner’s on create and every whole write', async () => {
  const pinned = [{ id: 'idea', text: 'Keep it' }];
  for (const fields of [{ autonomy: 'own' }, { autonomy: 'ask' }, { pinned }]) {
    const refused = await send('POST', '/v1/topics', agentIn(LEAD), { topic: { ...TOPIC, ...fields } });
    expect(refused.status).toBe(403);
    expect(refused.body).toContain('owner');
  }
  const made = await makeTopic();
  const owner = { ...TOPIC, autonomy: 'own', pinned };
  expect((await send('PUT', `/v1/topics/${made.id}`, human, { etag: made.etag, topic: owner })).status).toBe(200);
  const shortcut = { 'x-fy-topic-owner-write': '1' };
  const same = { etag: `${made.id}.v2`, topic: owner };
  // The daemon authenticates shortcuts even when values are unchanged or the CLI session environment is absent.
  expect((await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), same, shortcut)).status).toBe(403);
  expect((await send('PUT', `/v1/topics/${made.id}`, human, same, shortcut)).status).toBe(200);
  for (const fields of [{ autonomy: 'ask' }, { pinned: [] }, { autonomy: undefined }]) {
    const refused = await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), {
      etag: `${made.id}.v2`,
      topic: { ...owner, ...fields },
    });
    expect(refused.status).toBe(403);
  }
  expect(
    (
      await send('PUT', `/v1/topics/${made.id}`, agentIn(LEAD), {
        etag: `${made.id}.v2`,
        topic: { ...owner, context: 'Updated by lead' },
      })
    ).status,
  ).toBe(200);
  expect((await readTopic(made.id)).topic).toMatchObject({ autonomy: 'own', pinned });
});
