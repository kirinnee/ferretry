/**
 * Review round 1 of the topics and agendas (PR 3520): one test per named case, each of which failed before its fix.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type TopicActivitySource, oneOffHash, oneOffKey } from '../../../../contract/v2/index.ts';
import { AsksRetentionDb } from '../../../../daemon/adapters/store/retention-db.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { MAX_OBJECT_BYTES } from '../../../../daemon/lib/topics/statements.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const FAR = '2999-01-01T00:00:00.000Z';

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let board: TopicActivitySource = { runningOn: async () => 0 };

beforeAll(async () => {
  // One clock for the whole stack (the rig's own ticks fake seconds), so a listing and the writes after it are ordered as in life.
  rig = await asksRig({ now: () => new Date().toISOString() });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: ((key: string) =>
      key === 'board' ? { runningOn: (id: string) => board.runningOn(id) } : { active: async () => [] }) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (
  method: string,
  path: string,
  who: Parameters<typeof call>[0] extends infer R ? (R extends { headers?: infer H } ? H : never) : never,
  body?: unknown,
) =>
  await call({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
    headers: who as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] as unknown[] };
const body = (
  topic: string,
  rounds: unknown[] = [{ action: { type: 'got-it' }, after: 'Closed.' }],
  over: object = {},
) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds,
  links: { tasks: [], artifacts: [] },
  ...over,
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
const makeTopic = async (who: Parameters<typeof send>[2] = agentIn(LEAD), topic: object = TOPIC) =>
  jsonBody(await send('POST', '/v1/topics', who, { topic, newItem: { reason: 'fixture' } })) as {
    id: string;
    etag: string;
  };
const makeAgenda = async (
  topic: string,
  rounds?: unknown[],
  who: Parameters<typeof send>[2] = agentIn(LEAD),
  over?: object,
) => {
  const made = await send('POST', '/v1/agendas', who, { agenda: body(topic, rounds, over) });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return jsonBody(made) as { id: string; etag: string };
};
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readAgenda = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as any;
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readTopic = async (id: string) => jsonBody(await send('GET', `/v1/topics/${id}`, human)) as any;
const answer = (id: string, etag: string, reply: unknown) =>
  send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply });
const meta = (requestId: string) => ({ requestId, by: 'host' });

describe('a rewrite and a reply to one agenda are never both half way through (GPT 1)', () => {
  test('a reply that is applying holds the rewrite until it settles; the rewrite then finds a newer agenda', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    const applied: string[] = [];
    let entered!: () => void;
    const inside = new Promise<void>(resolve => (entered = resolve));
    let release!: () => void;
    const paused = new Promise<void>(resolve => (release = resolve));
    rig
      .service()
      .view(LEAD)
      .registerSource({
        apply: async applying => {
          applied.push(applying.ask);
          entered();
          await paused;
          return 'applied';
        },
      });
    const replying = answer(made.id, made.etag, { type: 'choice', choice: 'now' });
    await inside;
    const rewriting = send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: made.etag,
      agenda: body(topic.id, [{ action: { type: 'got-it' }, after: 'Rewritten.' }]),
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    expect((await replying).status).toBe(200);
    // the rewrite waited its turn, then read the agenda as the reply left it (answered: its round is frozen), so it is refused
    expect((await rewriting).status).toBe(400);
    expect(applied).toEqual([made.id]);
    const read = await readAgenda(made.id);
    expect(read.state).toBe('answered');
    expect(read.agenda.rounds[0].reply).toMatchObject({ answer: { choice: 'now' } });
    expect(read.action.type).toBe('choice');
    rig
      .service()
      .view(LEAD)
      .registerSource({ apply: async () => 'applied' });
  });

  test('a rewrite that came first leaves the reply refused before the raiser is reached', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    let reached = 0;
    rig
      .service()
      .view(LEAD)
      .registerSource({
        apply: async () => {
          reached += 1;
          return 'applied';
        },
      });
    const put = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: made.etag,
      agenda: body(topic.id, [{ action: { type: 'got-it' }, after: 'Rewritten.' }]),
    });
    expect(put.status).toBe(200);
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' })).status).toBe(409);
    expect(reached).toBe(0);
    rig
      .service()
      .view(LEAD)
      .registerSource({ apply: async () => 'applied' });
  });

  // Replaces "it must fit the round": the owner said Later works on every open round (2026-12-23), so a choice round parks.
  test('a later reply is checked inside the same queue and parks any open round', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    expect((await answer(made.id, made.etag, { type: 'later', until: FAR })).status).toBe(200);
  });
});

describe('a topic and an agenda are not answered through the ask verbs (Opus 3 / GPT 8)', () => {
  const asks = () => rig.service().view('host');
  const refused = async (run: () => Promise<unknown>, text: RegExp) => {
    const error = await run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.message).toMatch(text);
  };

  test('no verb of the ask API moves a topic', async () => {
    const topic = await makeTopic();
    await refused(() => asks().answer(topic.id as never, { effect: 'done' }, meta('t-answer')), /is a topic/u);
    await refused(() => asks().close(topic.id as never, { reason: 'dismissed' }, meta('t-close')), /is a topic/u);
    await refused(() => asks().snooze(topic.id as never, { until: FAR as never }, meta('t-snooze')), /is a topic/u);
    await refused(
      () =>
        rig
          .service()
          .patch(
            'host',
            topic.id as never,
            { etag: topic.etag, kind: 'topic', title: 'x', why: 'y', tabs: [] } as never,
            meta('t-patch'),
          ),
      /is a topic/u,
    );
    for (const action of ['dismiss', 'resolve', 'unsnooze'] as const)
      await refused(
        () =>
          rig
            .service()
            .view('agenda')
            .ownerAction({ action, ask: topic.id as never }, meta(`t-owner-${action}`)),
        /is a topic/u,
      );
    await refused(
      () =>
        rig
          .service()
          .view('agenda')
          .ownerAction({ action: 'snooze', ask: topic.id as never, until: FAR as never }, meta('t-owner-snooze')),
      /is a topic/u,
    );
    // it is still what it was: open, listed, takes agendas
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    expect((await topics.dueTopics(FAR, 500)).map(row => row.id)).toContain(topic.id);
    expect((await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: body(topic.id) })).status).toBe(200);
  });

  test('an agenda is replied to only through its own route, which checks the reply against the round', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    await refused(
      () => asks().answer(made.id as never, { effect: 'choose', choice: 'zzz-not-an-option' }, meta('a-answer')),
      /is an agenda/u,
    );
    await refused(() => asks().snooze(made.id as never, { until: FAR as never }, meta('a-snooze')), /is an agenda/u);
    await refused(
      () =>
        rig
          .service()
          .patch(
            'host',
            made.id as never,
            { etag: made.etag, kind: 'agenda', title: 'x', why: 'y', tabs: [] } as never,
            meta('a-patch'),
          ),
      /is an agenda/u,
    );
    await refused(
      () =>
        rig
          .service()
          .view('agenda')
          .ownerAction({ action: 'resolve', ask: made.id as never }, meta('a-resolve')),
      /is an agenda/u,
    );
    await refused(
      () =>
        rig
          .service()
          .view('agenda')
          .ownerAction({ action: 'snooze', ask: made.id as never, until: FAR as never }, meta('a-osnooze')),
      /is an agenda/u,
    );
    expect(await readAgenda(made.id)).toMatchObject({ state: 'open', waiting: 'owner' });
    // the raiser's or the owner's clear is still theirs
    await rig
      .service()
      .view('agenda')
      .ownerAction({ action: 'dismiss', ask: made.id as never }, meta('a-dismiss'));
    expect(await readAgenda(made.id)).toMatchObject({ state: 'dismissed', closedAs: 'dismissed' });
    const other = await makeAgenda(topic.id);
    await asks().close(other.id as never, { reason: 'withdrawn' }, meta('a-close'));
    expect(await readAgenda(other.id)).toMatchObject({ state: 'dismissed' });
  });

  test('the agenda route refuses what is not an agenda', async () => {
    const topic = await makeTopic();
    expect((await answer(topic.id, `${topic.id}.v1`, { type: 'got-it' })).status).toBe(404);
  });
});

describe('what is stored can be read back (GPT 2)', () => {
  test('two tabs that are valid alone but together too large to read back are refused, not stored', async () => {
    const cjk = '漢'.repeat(200_000);
    const tabs = [
      { id: 'a', title: 'A', type: 'x', body: cjk },
      { id: 'b', title: 'B', type: 'x', body: cjk },
    ];
    const made = await send('POST', '/v1/topics', agentIn(LEAD), {
      topic: { ...TOPIC, tabs },
      newItem: { reason: 'fixture' },
    });
    expect(made.status).toBe(409);
    expect(made.body).toContain(`at most ${MAX_OBJECT_BYTES / 1024} KiB`);
  });

  test('control characters count at their escaped size; a large write that fits is read back whole', async () => {
    const noisy = { id: 'a', title: 'A', type: 'x', body: '\u0001'.repeat(190_000) };
    expect(
      (
        await send('POST', '/v1/topics', agentIn(LEAD), {
          topic: { ...TOPIC, tabs: [noisy] },
          newItem: { reason: 'fixture' },
        })
      ).status,
    ).toBe(409);
    const big = await makeTopic(agentIn(LEAD), {
      ...TOPIC,
      tabs: [{ id: 'a', title: 'A', type: 'x', body: 'x'.repeat(190_000) }],
    });
    expect((await readTopic(big.id)).topic.tabs[0].body).toHaveLength(190_000);
    const next = await send('PUT', `/v1/topics/${big.id}`, agentIn(LEAD), {
      etag: big.etag,
      topic: { ...TOPIC, tabs: [noisy] },
    });
    expect(next.status).toBe(409);
    const heavy = { whereWeAre: '\u0001'.repeat(64_000), context: '\u0001'.repeat(64_000) };
    expect((await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: body(big.id, undefined, heavy) })).status).toBe(
      409,
    );
    const light = { whereWeAre: '\u0001'.repeat(20_000), context: '\u0001'.repeat(20_000) };
    expect((await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: body(big.id, undefined, light) })).status).toBe(
      200,
    );
  });

  test('five agendas of 64,000 characters are listed and the topic is read: a list carries rows, never documents', async () => {
    const topic = await makeTopic(human);
    for (let i = 0; i < 5; i += 1) await makeAgenda(topic.id, undefined, human, { whereWeAre: 'w'.repeat(64_000) });
    const listed = await send('GET', `/v1/agendas?topic=${topic.id}`, human);
    expect(listed.status).toBe(200);
    expect((jsonBody(listed) as { agendas: unknown[] }).agendas).toHaveLength(5);
    expect((await readTopic(topic.id)).agendas).toHaveLength(5);
  });
});

describe('an archived agenda still shows its reply (GPT 3)', () => {
  test('the answer stays on its round after the retention archive; a dismissal reads as one and has no reply', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' })).status).toBe(200);
    const retention = new AsksRetentionDb(rig.store());
    expect(await retention.archive({ id: made.id })).toMatchObject({ result: 'archived' });
    const read = await readAgenda(made.id);
    expect(read).toMatchObject({ state: 'archived', closedAs: 'answered' });
    expect(read.agenda.rounds[0].reply).toMatchObject({ by: 'host', answer: { effect: 'choose', choice: 'now' } });
    const dismissed = await makeAgenda(topic.id);
    await rig
      .service()
      .view('asks')
      .close(dismissed.id as never, { reason: 'dismissed' }, meta('d-1'));
    await retention.archive({ id: dismissed.id });
    const gone = await readAgenda(dismissed.id);
    expect(gone).toMatchObject({ state: 'archived', closedAs: 'dismissed' });
    expect(gone.agenda.rounds[0].reply).toBeUndefined();
    expect((await readAgenda((await makeAgenda(topic.id)).id)).closedAs).toBeUndefined();
  });
});

describe('what runs on a topic keeps it, and the archive decides again where it writes (GPT 4, 5)', () => {
  test('the board is asked by the machine-wide ask id, for a topic a ferret or the owner wrote', async () => {
    const asked: string[] = [];
    board = {
      runningOn: async id => {
        asked.push(id);
        return 1;
      },
    };
    const mine = await makeTopic(agentIn(LEAD));
    const owners = await makeTopic(human);
    expect(await topics.archiveTopic(mine.id, FAR)).toBe('in_use');
    expect(await topics.archiveTopic(owners.id, FAR)).toBe('in_use');
    expect(asked).toEqual([mine.id, owners.id]);
    board = { runningOn: async () => 0 };
  });

  test('a topic listed as due is kept when an agenda opened and closed after the listing', async () => {
    const topic = await makeTopic();
    const due = (await topics.dueTopics(FAR, 500)).find(row => row.id === topic.id);
    expect(due).toBeDefined();
    await new Promise(resolve => setTimeout(resolve, 10));
    const made = await makeAgenda(topic.id);
    expect((await answer(made.id, made.etag, { type: 'got-it' })).status).toBe(200);
    // the agenda is closed, so no open agenda stops the write: its age does
    expect(await topics.archiveTopic(topic.id, due?.at as string)).toBe('in_use');
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    expect(await topics.archiveTopic(topic.id, FAR)).toBe('archived');
  });

  test('a topic with no listing is never archived on the job’s word', async () => {
    const topic = await makeTopic();
    expect(await topics.archiveTopic(topic.id, '')).toBe('in_use');
  });

  test('a new agenda on an archived topic brings the topic back in the same transaction', async () => {
    const topic = await makeTopic();
    expect(await topics.archiveTopic(topic.id, FAR)).toBe('archived');
    const archived = await readTopic(topic.id);
    const made = await makeAgenda(topic.id);
    const back = await readTopic(topic.id);
    expect(back).toMatchObject({ state: 'open' });
    expect(back.etag).not.toBe(archived.etag);
    expect(back.agendas).toMatchObject([{ id: made.id, state: 'open' }]);
    expect((await topics.dueTopics(FAR, 500)).map(row => row.id)).not.toContain(topic.id);
  });

  test('a round written after a reply on an archived topic brings it back, and a topic written again waits its age out', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    expect((await answer(made.id, made.etag, { type: 'got-it' })).status).toBe(200);
    expect(await topics.archiveTopic(topic.id, FAR)).toBe('archived');
    const answered = await readAgenda(made.id);
    const next = [
      ...answered.agenda.rounds.map((round: { action: unknown; after: string }) => ({
        action: round.action,
        after: round.after,
      })),
      { action: { type: 'got-it' }, after: 'Again.' },
    ];
    expect(
      (
        await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
          etag: answered.etag,
          agenda: body(topic.id, next),
        })
      ).status,
    ).toBe(200);
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    // a topic written again is not due at once, whatever its old agendas' age
    const second = await makeTopic();
    const old = await makeAgenda(second.id);
    await answer(old.id, old.etag, { type: 'got-it' });
    expect(await topics.archiveTopic(second.id, FAR)).toBe('archived');
    const read = await readTopic(second.id);
    await new Promise(resolve => setTimeout(resolve, 10));
    const before = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(
      (await send('PUT', `/v1/topics/${second.id}`, agentIn(LEAD), { etag: read.etag, topic: TOPIC })).status,
    ).toBe(200);
    expect((await topics.dueTopics(before, 500)).map(row => row.id)).not.toContain(second.id);
    expect((await topics.dueTopics(FAR, 500)).map(row => row.id)).toContain(second.id);
  });
});

describe('an existing item is a topic for every topic operation (GPT 6)', () => {
  const raiseOld = async (requestId: string) =>
    await rig
      .service()
      .view('plugin-old')
      .raise(
        {
          kind: 'choice',
          title: 'Which region?',
          why: 'We must pick one.',
          options: [{ label: 'eu' }, { label: 'us' }],
          about: { kind: 'task', ref: 'F7' },
          tabs: [{ name: 'Notes', body: 'two' }],
          raisedBy: 'daemon',
        },
        { requestId },
      );

  test('an agenda is written on it, and it lists its own pending ask first and the new agenda after', async () => {
    const old = await raiseOld('legacy-1');
    const made = await send('POST', '/v1/agendas', human, { agenda: body(old) });
    expect(made.status).toBe(200);
    const id = (jsonBody(made) as { id: string }).id;
    const read = await readTopic(old);
    expect(read.agendas.map((row: { id: string }) => row.id)).toEqual([old, id]);
    const listed = jsonBody(await send('GET', `/v1/agendas?topic=${old}`, human)) as { agendas: { id: string }[] };
    expect(listed.agendas.map(row => row.id)).toEqual([old, id]);
    const closed = jsonBody(await send('GET', `/v1/agendas?topic=${old}&state=closed`, human)) as {
      agendas: unknown[];
    };
    expect(closed.agendas).toEqual([]);
    expect((await readAgenda(id)).topic).toBe(old);
    // an old item is still not archived by the topics' job
    expect(await topics.archiveTopic(old, FAR)).toBe('gone');
    expect(await rig.service().show(old as never)).toMatchObject({ state: 'open' });
  });

  test('it is written whole through its own patch, with its etag', async () => {
    const old = await raiseOld('legacy-2');
    const read = await readTopic(old);
    const next = {
      ...read.topic,
      premise: 'Pick one soon.',
      tabs: [{ id: 'notes', title: 'Notes', type: 'tab', body: 'three' }],
    };
    const stale = await send('PUT', `/v1/topics/${old}`, human, { etag: `${old}.v9`, topic: next });
    expect(stale.status).toBe(409);
    const done = await send('PUT', `/v1/topics/${old}`, human, { etag: read.etag, topic: next });
    expect(jsonBody(done)).toEqual({ etag: `${old}.v2`, changed: true });
    expect(await rig.service().show(old as never)).toMatchObject({
      why: 'Pick one soon.',
      options: [{ label: 'eu' }, { label: 'us' }],
    });
    expect((await readTopic(old)).topic.tabs).toMatchObject([{ title: 'Notes', body: 'three' }]);
    // a topic the item cannot hold is refused with the sentence
    const bad = { ...next, tabs: [{ id: 'x', title: 'a=b', type: 'tab', body: 'z' }] };
    const refused = await send('PUT', `/v1/topics/${old}`, human, { etag: `${old}.v2`, topic: bad });
    expect(refused.status).toBe(400);
    expect(refused.body).toContain('cannot hold that topic');
    expect((await send('PUT', '/v1/topics/A999999', human, { etag: 'A999999.v1', topic: next })).status).toBe(404);
    const plain = await rig
      .service()
      .view('plugin-old')
      .raise({ kind: 'notice', title: 'n', why: 'w', raisedBy: 'daemon' }, { requestId: 'legacy-3' });
    expect(
      (await send('PUT', `/v1/topics/${plain}`, agentIn(LEAD), { etag: `${plain}.v1`, topic: TOPIC })).status,
    ).toBe(403);
  });
});

describe('a one-off request has its own small topic and agenda (GPT 7, D19)', () => {
  const request = {
    key: 'vault.input:req-1',
    title: 'A GitHub code',
    premise: 'The agent needs the code from your phone.',
    after: 'Type it in the input; this closes then.',
  };

  test('is made once per key: the same two ids come back, even after a crash between the two writes', async () => {
    const first = await topics.oneOff('vault', request);
    expect(await topics.oneOff('vault', request)).toEqual(first);
    const read = await readTopic(first.topic);
    expect(read).toMatchObject({
      state: 'open',
      topic: { title: 'A GitHub code' },
      agendas: [{ id: first.agenda, action: 'got-it' }],
    });
    expect(await readAgenda(first.agenda)).toMatchObject({ topic: first.topic, waiting: 'owner' });
    const found = await rig
      .service()
      .view('vault')
      .find({ key: oneOffKey(request.key), state: ['open'], limit: 1 });
    expect(found.rows.map(row => row.id)).toEqual([first.agenda]);
    // the producer ends the request: the agenda closes and the topic is pruned like any other
    await rig
      .service()
      .view('vault')
      .close(first.agenda as never, { reason: 'withdrawn' }, meta('vault-close'));
    expect((await topics.dueTopics(FAR, 500)).map(row => row.id)).toContain(first.topic);
    expect(await topics.archiveTopic(first.topic, FAR)).toBe('archived');
    // a crash after the topic and before the agenda: the topic is found again by its request id
    const partial = { ...request, key: 'vault.input:req-2' };
    const made = await topics.createTopic(
      'vault',
      { topic: { title: partial.title, premise: partial.premise, context: '', tabs: [] }, urgency: 1 },
      { requestId: `oneoff:${oneOffHash('vault.input:req-2')}:topic` },
    );
    const again = await topics.oneOff('vault', partial, { by: 'vault' });
    expect(again.topic).toBe(made.id);
    expect(again.agenda).toBeDefined();
  });
});

describe('pick-many values are the options the field offered (GPT 9)', () => {
  const form = {
    type: 'form',
    fields: [{ id: 'regions', type: 'many', label: 'Regions', options: [{ label: 'eu' }, { label: 'us' }] }],
  };

  test('a value the field never offered is refused; the picks are a list and stay a list', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: form, after: 'We deploy there.' }]);
    const reply = (values: unknown) => answer(made.id, made.etag, { type: 'form', values });
    expect((await reply({ regions: ['mars'] })).status).toBe(400);
    expect((await reply({ regions: 'eu' })).status).toBe(400);
    expect((await reply({ regions: ['eu', 'eu'] })).status).toBe(400);
    // nothing is required (&F922): an empty list is a field left empty, and the form can still be answered
    expect((await reply({ regions: ['eu', 'us'] })).status).toBe(200);
    const read = await readAgenda(made.id);
    expect(read.state).toBe('answered');
    expect(read.agenda.rounds[0].reply.answer.values).toEqual({ regions: ['eu', 'us'] });
  });
});

describe('open agendas come first, and the closed ones are paged (GPT 10)', () => {
  test('the only open agenda is on top of 25 newer closed ones, and the closed ones page on', async () => {
    const topic = await makeTopic(human);
    const open = await makeAgenda(topic.id, undefined, human);
    for (let i = 0; i < 25; i += 1) {
      const made = await makeAgenda(topic.id, undefined, human);
      await answer(made.id, made.etag, { type: 'got-it' });
    }
    const read = await readTopic(topic.id);
    expect(read.agendas[0]).toMatchObject({ id: open.id, state: 'open' });
    expect(read.agendas).toHaveLength(21);
    // The closed list goes on from a PLACE: when its last row ended, then its id.
    expect(read.moreClosed).toBe(`${read.agendas.at(-1).closedAt}~${read.agendas.at(-1).id}`);
    const page = jsonBody(
      await send('GET', `/v1/agendas?topic=${topic.id}&state=closed&before=${read.moreClosed}&limit=10`, human),
    ) as { agendas: { id: string; state: string }[]; next?: string };
    expect(page.agendas).toHaveLength(5);
    expect(page.next).toBeUndefined();
    expect(page.agendas.every(row => row.state === 'answered')).toBe(true);
    const first = jsonBody(await send('GET', `/v1/agendas?topic=${topic.id}&state=closed&limit=10`, human)) as {
      agendas: unknown[];
      next?: string;
    };
    expect(first.agendas).toHaveLength(10);
    expect(first.next).toBeDefined();
    expect((await send('GET', `/v1/agendas?topic=${topic.id}&before=nope`, human)).status).toBe(400);
    expect((await send('GET', `/v1/agendas?topic=${topic.id}&limit=0`, human)).status).toBe(400);
  });
});

describe('an agenda is not written on a topic that is no longer open', () => {
  test('the write that brings the topic back refuses, and nothing is stored', async () => {
    const topic = await makeTopic();
    const done = await rig.db().mutate({
      request: { caller: 'test', requestId: 'close-topic', digest: 'x', result: '{}' },
      statements: [{ sql: "UPDATE asks SET state = 'dismissed' WHERE id = ?", params: [Number(topic.id.slice(1))] }],
    });
    expect(done.ok).toBe(true);
    const refused = await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: body(topic.id) });
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('no longer an open topic');
    expect((await send('GET', `/v1/agendas?topic=${topic.id}`, human)).body).toContain('"agendas":[]');
  });
});
