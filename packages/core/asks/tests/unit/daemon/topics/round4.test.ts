/**
 * Review round 4 of the topics and agendas (PR 3520). ONE ATTEMPT AT A TIME: while a round is answering EVERY reply to that agenda is
 * refused until that one attempt settles; request ids are scoped by agenda; the whole etag is verified before anything; a legacy
 * item is read in one transaction; a form field named like an Object property is an ordinary field.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { MAX_AGENDA_TABS } from '../../../../contract/snapshot/agenda.ts';
import { replyProblem } from '../../../../contract/v2/index.ts';
import { readDocument } from '../../../../daemon/lib/document.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { TAB_CHUNK_BYTES } from '../../../../daemon/find/plans.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const NOW = () => new Date().toISOString();

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;

const wire = (): void => {
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
};
beforeAll(async () => {
  rig = await asksRig({ now: NOW, applyDeadlineMs: 60 });
  wire();
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown, requestId?: string) =>
  await call({
    method,
    path,
    query: [],
    headers: (requestId === undefined ? who : { ...(who as object), 'x-fy-request-id': requestId }) as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] as unknown[] };
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'now', label: 'Ship now' },
    { id: 'monday', label: 'Ship Monday' },
  ],
  recommended: 'monday',
  why: 'Friday deploys are risky.',
};
const GOT_IT = { action: { type: 'got-it' }, after: 'Closed.' };
const body = (topic: string, rounds: unknown[]) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds,
  links: { tasks: [], artifacts: [] },
});
const makeTopic = async () =>
  jsonBody(await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } })) as {
    id: string;
    etag: string;
  };
const makeAgenda = async (topic: string, rounds: unknown[] = [{ action: CHOICE, after: 'It goes out.' }]) =>
  jsonBody(await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: body(topic, rounds) })) as {
    id: string;
    etag: string;
  };
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readAgenda = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as any;
const choose = (id: string, etag: string, choice: string, requestId?: string) =>
  send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply: { type: 'choice', choice } }, requestId);
const later = (id: string, etag: string, requestId?: string) =>
  send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply: { type: 'later' } }, requestId);
const rewrite = (id: string, etag: string, topic: string, rounds: unknown[]) =>
  send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), { etag, agenda: body(topic, rounds) });
const until = async (done: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 5000 && !(await done()); tries += 1) await new Promise(resolve => setImmediate(resolve));
};
const SENTENCE = 'an answer is being applied; read it again shortly';

/** A raiser that applies by answer id (idempotent) and can hold chosen agendas until released. */
const holding = (heldAsk: () => string[]) => {
  const applied = new Map<string, string | undefined>();
  const calls: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  return {
    applied,
    calls,
    release: () => release(),
    source: {
      apply: async (input: { ask: string; answerId: string; answer: { choice?: string } }) => {
        calls.push(input.ask);
        if (heldAsk().includes(input.ask)) await held;
        if (!applied.has(input.answerId)) applied.set(input.answerId, input.answer.choice);
        return 'applied' as const;
      },
    },
  };
};

describe('one attempt at a time (r4 #1, #2, #3)', () => {
  test('probe 1: a retry of the same choice and another choice are both refused while the first is out; the first is the answer', async () => {
    const topic = await makeTopic();
    const a = await makeAgenda(topic.id);
    const raiser = holding(() => [a.id]);
    rig.service().view(LEAD).registerSource(raiser.source);
    expect((await choose(a.id, a.etag, 'now', 'late-orig')).status).toBe(503);
    const retry = await choose(a.id, a.etag, 'now', 'late-retry');
    const second = await choose(a.id, a.etag, 'monday', 'late-alternate');
    expect([retry.status, retry.body]).toEqual([409, expect.stringContaining(SENTENCE)]);
    expect([second.status, second.body]).toEqual([409, expect.stringContaining(SENTENCE)]);
    raiser.release();
    await until(async () => (await readAgenda(a.id)).state === 'answered');
    const read = await readAgenda(a.id);
    expect([...raiser.applied.values()]).toEqual(['now']);
    expect(read.agenda.rounds[0].reply.answer.choice).toBe('now');
    expect(raiser.calls).toEqual([a.id]);
  });

  test('every reply is refused while the round is answering: the same id, another id, another words, a later', async () => {
    const topic = await makeTopic();
    const a = await makeAgenda(topic.id);
    const raiser = holding(() => [a.id]);
    rig.service().view(LEAD).registerSource(raiser.source);
    expect((await choose(a.id, a.etag, 'now', 'same-id')).status).toBe(503);
    for (const attempt of [
      await choose(a.id, a.etag, 'now', 'same-id'),
      await choose(a.id, a.etag, 'now', 'fresh-id'),
      await choose(a.id, a.etag, 'monday', 'same-id'),
      await choose(a.id, a.etag, 'monday', 'other-id'),
      await later(a.id, a.etag, 'later-id'),
    ])
      expect([attempt.status, attempt.body]).toEqual([409, expect.stringContaining(SENTENCE)]);
    expect((await readAgenda(a.id)).answering).toBe(true);
    raiser.release();
    await until(async () => (await readAgenda(a.id)).state === 'answered');
    // settled: the first request id is a replay and answers what it first had
    expect((await choose(a.id, a.etag, 'now', 'same-id')).status).toBe(200);
    expect(raiser.calls).toEqual([a.id]);
  });

  test('a failed attempt leaves the round open again, and the next reply is a new attempt', async () => {
    const topic = await makeTopic();
    const a = await makeAgenda(topic.id);
    const outcomes: ('throws' | 'refused' | 'applied')[] = ['throws', 'refused', 'applied'];
    rig
      .service()
      .view(LEAD)
      .registerSource({
        apply: async () => {
          const next = outcomes.shift();
          if (next === 'throws') throw new Error('fell over');
          return next === 'refused' ? { refused: 'not now' } : 'applied';
        },
      });
    expect((await choose(a.id, a.etag, 'now', 'try-1')).status).toBe(500);
    expect((await readAgenda(a.id)).answering).toBeUndefined();
    expect((await choose(a.id, a.etag, 'now', 'try-2')).status).toBe(409);
    expect((await readAgenda(a.id)).state).toBe('open');
    expect((await choose(a.id, a.etag, 'now', 'try-3')).status).toBe(200);
    expect((await readAgenda(a.id)).state).toBe('answered');
  });

  test('probe 2A: the same request id on two agendas is two requests; the held one still finishes with its own receipt', async () => {
    const topic = await makeTopic();
    const a = await makeAgenda(topic.id);
    const b = await makeAgenda(topic.id);
    const raiser = holding(() => [a.id]);
    rig.service().view(LEAD).registerSource(raiser.source);
    expect((await choose(a.id, a.etag, 'now', 'cross-agenda-retry')).status).toBe(503);
    const other = await choose(b.id, b.etag, 'monday', 'cross-agenda-retry');
    expect(other.status).toBe(200);
    raiser.release();
    await until(async () => (await readAgenda(a.id)).state === 'answered');
    expect((await readAgenda(a.id)).answering).toBeUndefined();
    expect((await readAgenda(a.id)).agenda.rounds[0].reply.answer.choice).toBe('now');
    expect((await readAgenda(b.id)).agenda.rounds[0].reply.answer.choice).toBe('monday');
    // each agenda's own copy of the request answers from its own receipt; the same id with other words on the same agenda is a conflict
    expect((await choose(a.id, a.etag, 'now', 'cross-agenda-retry')).status).toBe(200);
    expect((await choose(b.id, b.etag, 'monday', 'cross-agenda-retry')).status).toBe(200);
    expect((await choose(a.id, a.etag, 'monday', 'cross-agenda-retry')).status).toBe(409);
  });

  test('probe 2B: the original request is replayed after it settled, even when the thread has moved on', async () => {
    const topic = await makeTopic();
    const a = await makeAgenda(topic.id);
    const raiser = holding(() => [a.id]);
    rig.service().view(LEAD).registerSource(raiser.source);
    expect((await choose(a.id, a.etag, 'now', 'receipt-first')).status).toBe(503);
    expect((await choose(a.id, a.etag, 'now', 'receipt-retry')).status).toBe(409);
    raiser.release();
    await until(async () => (await readAgenda(a.id)).state === 'answered');
    const read = await readAgenda(a.id);
    expect((await rewrite(a.id, read.etag, topic.id, [{ action: CHOICE, after: 'It goes out.' }, GOT_IT])).status).toBe(
      200,
    );
    const replay = await choose(a.id, a.etag, 'now', 'receipt-first');
    expect([replay.status, jsonBody(replay)]).toEqual([200, { answered: true }]);
  });

  test('probe 3: an answered round refuses another agenda’s etag, and an etag of another version, even for the same reply', async () => {
    const topic = await makeTopic();
    const a = await makeAgenda(topic.id);
    const b = await makeAgenda(topic.id);
    rig
      .service()
      .view(LEAD)
      .registerSource({ apply: async () => 'applied' });
    expect((await choose(a.id, a.etag, 'now', 'etag-first')).status).toBe(200);
    const wrong = await choose(a.id, b.etag, 'now', 'etag-wrong-agenda');
    expect([wrong.status, wrong.body]).toEqual([409, expect.stringContaining('changed since you read it')]);
    expect((await choose(a.id, `${a.id}.v7`, 'now', 'etag-wrong-version')).status).toBe(409);
    // an etag with no id in it never gets past the door
    expect((await choose(a.id, 'nonsense', 'now', 'etag-no-target')).status).toBe(400);
    expect((await later(a.id, b.etag, 'etag-later')).status).toBe(409);
    // the right etag with the same reply is the recorded answer again
    expect((await choose(a.id, a.etag, 'now', 'etag-right')).status).toBe(200);
    // the receipt is the whole etag: the same id and words with another agenda's etag is another request
    expect((await choose(a.id, b.etag, 'now', 'etag-first')).status).toBe(409);
  });
});

describe('an old item is read in one transaction (r4 #4)', () => {
  const raiseOld = async (id: string, tabs: { name: string; body: string }[]) =>
    await rig
      .service()
      .view(id)
      .raise(
        { kind: 'notice', title: 'Notice', why: 'Old premise', tabs, raisedBy: 'daemon' },
        { requestId: `old-${id}` },
      );

  test('the held-tab probe: a writer that gets in before the tabs are read cannot pair an old etag with new tabs', async () => {
    const old = await raiseOld('legacy-held', [{ name: 'Notes', body: 'Old tab' }]);
    const actual = rig.store();
    let armed = true;
    const reader = new TopicsService({
      store: {
        ask: (id: number) => actual.ask(id),
        rows: (plan: never) => actual.rows(plan),
        one: (plan: never) => actual.one(plan),
        together: async (plans: never) => {
          if (armed) {
            armed = false;
            const response = await send('PUT', `/v1/topics/${old}`, human, {
              etag: `${old}.v1`,
              topic: {
                title: 'Notice',
                premise: 'New premise',
                context: '',
                tabs: [{ id: 'notes', title: 'Notes', type: 'tab', body: 'New tab' }],
              },
            });
            expect(response.status).toBe(200);
          }
          return await actual.together(plans);
        },
      } as never,
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
    const result = await reader.readTopic(old, { existing: true });
    expect([result?.etag, result?.topic.premise, result?.topic.tabs[0]?.body]).toEqual([
      `${old}.v2`,
      'New premise',
      'New tab',
    ]);
  });

  test('a big tab (more than one part) and several tabs come back whole, in order, with the row, from one read', async () => {
    // more bytes than one chunk, and the chunk ends INSIDE a three-byte character: the parts are joined as bytes, then decoded
    const big = `a${'世'.repeat(180_000)}`;
    expect(Buffer.byteLength(big)).toBeGreaterThan(TAB_CHUNK_BYTES);
    const old = await raiseOld('legacy-big', [
      { name: 'First', body: big },
      { name: 'Second', body: 'two' },
    ]);
    const found = await readDocument(rig.store(), Number(old.slice(1)));
    expect(found?.read.document.tabs).toEqual([
      { name: 'First', body: big },
      { name: 'Second', body: 'two' },
    ]);
    expect(found?.read.etag).toBe(`${old}.v1`);
    const viaService = await rig.service().document('legacy-big', old);
    expect(viaService?.document.tabs).toHaveLength(2);
    expect(await readDocument(rig.store(), 987_654)).toBeUndefined();
    expect(await rig.service().document('legacy-big', 'A987654' as never)).toBeUndefined();
    expect(await rig.service().document('legacy-big', 'nonsense' as never)).toBeUndefined();
  });

  test('more tabs than a raise accepts, or a body past the parts one read carries, is refused, never cut', async () => {
    const old = await raiseOld('legacy-many', [{ name: 'One', body: 'x' }]);
    const id = Number(old.slice(1));
    const insert = (ord: number, text: string, length?: number) => ({
      sql: 'INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, ?, ?, ?)',
      params: [id, `Extra ${ord}`, ord, length === undefined ? text : text.repeat(length)],
    });
    const stamp = (requestId: string) => ({ caller: 'test', requestId, digest: 'd', result: '{}' });
    await rig.store().commit({
      request: stamp('many-1'),
      statements: Array.from({ length: MAX_AGENDA_TABS }, (_, at) => insert(at + 1, 'y')),
    });
    expect(await readDocument(rig.store(), id).catch((caught: unknown) => caught)).toMatchObject({ code: 'invalid' });
    const huge = await raiseOld('legacy-huge', [{ name: 'One', body: 'x' }]);
    await rig.store().commit({
      request: stamp('huge-1'),
      statements: [
        {
          sql: 'UPDATE ask_tabs SET body = ? WHERE ask_id = ?',
          params: ['z'.repeat(TAB_CHUNK_BYTES * 2 + 1), Number(huge.slice(1))],
        },
      ],
    });
    expect(await readDocument(rig.store(), Number(huge.slice(1))).catch((caught: unknown) => caught)).toMatchObject({
      code: 'invalid',
    });
  });
});

describe('a form field named like an Object property is an ordinary field (r4 #6)', () => {
  const fieldAgenda = async (id: string) =>
    await makeAgenda((await makeTopic()).id, [
      {
        action: { type: 'form', fields: [{ id, type: 'text', label: 'Original author', required: false }] },
        after: 'Done.',
      },
    ]);

  test('probe: an optional field named constructor, left out, is accepted as absent', async () => {
    const made = await fieldAgenda('constructor');
    rig
      .service()
      .view(LEAD)
      .registerSource({ apply: async () => 'applied' });
    const response = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: made.etag,
      reply: { type: 'form', values: {} },
    });
    expect(response.status).toBe(200);
  });

  test('an answered field named constructor is its own value, and a required one left out is asked for', async () => {
    const field = (required: boolean) => ({ id: 'constructor', type: 'text', label: 'Author', required });
    const action = (required: boolean) => ({ type: 'form', fields: [field(required)] }) as never;
    expect(replyProblem(action(false), { type: 'form', values: { constructor: 'me' } })).toBeUndefined();
    expect(replyProblem(action(true), { type: 'form', values: {} })).toBe('field constructor needs an answer');
  });

  test('constructor, toString and __proto__ are read as own properties only', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      const action = { type: 'form', fields: [{ id: name, type: 'text', label: 'x', required: false }] } as never;
      const required = { type: 'form', fields: [{ id: name, type: 'text', label: 'x' }] } as never;
      // absent: an optional field is skipped, a required one is asked for
      expect(replyProblem(action, { type: 'form', values: {} })).toBeUndefined();
      expect(replyProblem(required, { type: 'form', values: {} })).toBe(`field ${name} needs an answer`);
      // present as an own property (JSON.parse makes an own `__proto__`): it is the field's value
      const values = JSON.parse(`{"${name}":"mine"}`);
      expect(replyProblem(action, { type: 'form', values })).toBeUndefined();
      expect(replyProblem(required, { type: 'form', values })).toBeUndefined();
    }
  });

  test('toString and __proto__ are not a field id of an agenda: refused at the door, never a 500', async () => {
    const topic = await makeTopic();
    for (const id of ['toString', '__proto__'])
      expect(
        (
          await send('POST', '/v1/agendas', agentIn(LEAD), {
            agenda: body(topic.id, [
              { action: { type: 'form', fields: [{ id, type: 'text', label: 'x', required: false }] }, after: 'Done.' },
            ]),
          })
        ).status,
      ).toBe(400);
  });
});
