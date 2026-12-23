/**
 * Review round 5 of the topics and agendas (PR 3520), over real SQLite. The durable `answering` state is the only gate (an in-process
 * attempt is never applied again as if a restart had left it); a whole write to an old item keeps every tab's id, title and type; a
 * topic's read lists each agenda once; a form reply's shape and every member are checked before an optional field may be empty; the
 * one-off requests of a producer are found again by the start of their key and closed from either half.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { closeRequest, oneOffKey, openRequests } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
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
const until = async (done: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 5000 && !(await done()); tries += 1) await new Promise(resolve => setImmediate(resolve));
};
test('a queued reply cannot start a second apply between late completion and its commit', async () => {
  const topic = await makeTopic();
  const a = await makeAgenda(topic.id);
  let calls = 0;
  let applied: string | undefined;
  const heldApply = Promise.withResolvers<void>();
  const heldRead = Promise.withResolvers<void>();
  const enteredRead = Promise.withResolvers<void>();
  const store = rig.store();
  const read = store.ask.bind(store);
  rig
    .service()
    .view(LEAD)
    .registerSource({
      apply: async input => {
        calls++;
        if (calls === 1) {
          await heldApply.promise;
          applied = input.answer.choice;
        } else if (calls === 2) {
          throw new Error('transient acknowledgement failure');
        }
        return 'applied';
      },
    });
  expect((await choose(a.id, a.etag, 'now', 'r5-actual')).status).toBe(503);
  store.ask = async id => {
    const row = await read(id);
    store.ask = read;
    enteredRead.resolve();
    await heldRead.promise;
    return row;
  };
  const overlap = choose(a.id, a.etag, 'monday', 'r5-overlap');
  await enteredRead.promise;
  heldApply.resolve();
  await Bun.sleep(10);
  heldRead.resolve();
  const response = await overlap;
  await until(async () => (await readAgenda(a.id)).agenda.rounds[0].reply !== undefined);
  const got = await readAgenda(a.id);
  expect({
    status: response.status,
    sourceCalls: calls,
    applied,
    recorded: got.agenda.rounds[0].reply.answer.choice,
  }).toEqual({ status: 409, sourceCalls: 1, applied: 'now', recorded: 'now' });
});

test('a whole write to an existing topic keeps the supplied tab id and type', async () => {
  const id = await rig.service().view('old-plugin').raise(
    {
      kind: 'notice',
      title: 'Previously stored',
      why: 'The old premise',
      raisedBy: 'daemon',
      tabs: [],
    },
    { requestId: 'r5-legacy-item' },
  );
  const before = jsonBody(await send('GET', `/v1/topics/${id}`, human));
  const tab = { id: 'custom-id', title: 'Summary', type: 'summary', body: 'Current summary.' };
  const written = await send('PUT', `/v1/topics/${id}`, human, {
    etag: (before as { etag: string }).etag,
    topic: { ...TOPIC, tabs: [tab] },
  });
  expect(written.status).toBe(200);
  const after = jsonBody(await send('GET', `/v1/topics/${id}`, human));
  expect(after).toMatchObject({ topic: { tabs: [tab] } });
});

test('a topic response does not list one agenda twice when it is answered during the read', async () => {
  const t = await makeTopic();
  const a = await makeAgenda(t.id);
  const store = rig.store();
  const rows = store.rows.bind(store);
  rig
    .service()
    .view(LEAD)
    .registerSource({ apply: async () => 'applied' });
  store.rows = async <Row>(plan: Parameters<typeof store.rows>[0]): Promise<readonly Row[]> => {
    const result = await rows<Row>(plan);
    if (plan.sql.includes('o.topic_id') && plan.params[1] === 'open') {
      store.rows = rows;
      expect((await choose(a.id, a.etag, 'now', 'r5-answer-during-read')).status).toBe(200);
    }
    return result;
  };
  const response = jsonBody(await send('GET', `/v1/topics/${t.id}`, human)) as {
    agendas: { id: string; state: string }[];
  };
  const seen = response.agendas.filter(row => row.id === a.id).map(row => row.state);
  expect(seen).toEqual(['open']);
});

test('an optional pick-many only accepts listed options, including when submitted blank', async () => {
  const t = await makeTopic();
  const a = await makeAgenda(t.id, [
    {
      action: {
        type: 'form',
        fields: [
          { id: 'region', type: 'many', label: 'Region', required: false, options: [{ label: 'EU' }, { label: 'US' }] },
        ],
      },
      after: 'Continues.',
    },
  ]);
  const result = await send(
    'POST',
    `/v1/agendas/${a.id}/answer`,
    human,
    {
      etag: a.etag,
      reply: { type: 'form', values: { region: [' '] } },
    },
    'r5-blank-pick',
  );
  expect({ status: result.status, stored: (await readAgenda(a.id)).agenda.rounds[0].reply?.answer?.values }).toEqual({
    status: 400,
    stored: undefined,
  });
});

test('a whole write to an existing topic is a no-op when it says the same, and a change of only a tab id or type is a change', async () => {
  const id = await rig
    .service()
    .view('old-plugin')
    .raise(
      {
        kind: 'notice',
        title: 'Another item',
        why: 'The old premise',
        raisedBy: 'daemon',
        tabs: [{ name: 'Summary', body: 'Now.' }],
      },
      { requestId: 'r5-legacy-tabs' },
    );
  const read = async () =>
    jsonBody(await send('GET', `/v1/topics/${id}`, human)) as { etag: string; topic: { tabs: unknown[] } };
  const write = async (etag: string, tab: unknown, requestId: string) =>
    jsonBody(
      await send(
        'PUT',
        `/v1/topics/${id}`,
        human,
        { etag, topic: { ...TOPIC, premise: 'The old premise', tabs: [tab] } },
        requestId,
      ),
    ) as {
      etag: string;
      changed: boolean;
    };
  // before any whole write the tab reads as the old item gives it: an id made from its name, the type `tab`
  const first = await read();
  expect(first.topic.tabs).toEqual([{ id: 'summary', title: 'Summary', type: 'tab', body: 'Now.' }]);
  const custom = { id: 'custom-id', title: 'Summary', type: 'summary', body: 'Now.' };
  const written = await write(first.etag, custom, 'r5-tabs-1');
  expect(written.changed).toBe(true);
  expect((await read()).topic.tabs).toEqual([custom]);
  // the same document again: nothing changes (no version)
  const same = await write(written.etag, custom, 'r5-tabs-2');
  expect(same).toEqual({ etag: written.etag, changed: false });
  // only the type changed: the words are the same, and it is still a change
  const retyped = await write(written.etag, { ...custom, type: 'status' }, 'r5-tabs-3');
  expect(retyped.changed).toBe(true);
  expect(retyped.etag).not.toBe(written.etag);
  expect((await read()).topic.tabs).toEqual([{ ...custom, type: 'status' }]);
  // a tab the item holds under another name than the one written is read as the old item gives it (the projection never lies about a name)
  const renamed = await rig.service().document('host', id as never);
  await rig
    .service()
    .patch(
      'host',
      id as never,
      { ...(renamed?.document as object), etag: retyped.etag, tabs: [{ name: 'Notes', body: 'Now.' }] } as never,
      { requestId: 'r5-rename' },
    );
  expect((await read()).topic.tabs).toEqual([{ id: 'notes', title: 'Notes', type: 'tab', body: 'Now.' }]);
});

test('one-off requests are found again by the start of their key, from either half, and closed from either', async () => {
  const view = rig.service().view('accounts');
  const raiseAsk = async (key: string, requestId: string) =>
    await view.raise(
      { kind: 'notice', title: 'Approve', why: 'A sign-in waits', about: { kind: 'machine' }, raisedBy: 'daemon' },
      { requestId, raiseKey: key },
    );
  const oneOff = async (key: string) =>
    await topics.oneOff('accounts', { key, title: 'Approve', premise: 'A sign-in waits', after: 'Closes with it.' });
  const keys = ['accounts.r5-approval:a', 'accounts.r5-approval:b', 'accounts.r5-approval:c', 'accounts.r5-approval:d'];
  for (const [at, key] of keys.entries()) {
    await raiseAsk(key, `r5-ask-${at}`);
    await oneOff(key);
  }
  await raiseAsk('accounts.r5-other:x', 'r5-ask-other');
  await oneOff('accounts.r5-other:x');
  const open = async (key: string) => (await view.find({ key, state: ['open'], limit: 1 })).rows[0];
  // a: notice dismissed by the owner; b: agenda closed; c: whole; d: ended whole
  await view.close((await open(keys[0] as string))?.id as never, { reason: 'dismissed' }, { requestId: 'r5-d-a' });
  await view.close(
    (await open(oneOffKey(keys[1] as string)))?.id as never,
    { reason: 'withdrawn' },
    { requestId: 'r5-d-b' },
  );
  await closeRequest(view, keys[3] as string, { reason: 'withdrawn' }, 'r5-end-d');
  expect(await open(keys[3] as string)).toBeUndefined();
  expect(await open(oneOffKey(keys[3] as string))).toBeUndefined();

  const found = await openRequests(view, 'accounts.r5-approval:', ['notice']);
  expect(found.map(each => each.key).sort()).toEqual(keys.slice(0, 3));
  // another caller's requests under the same start are never found, and the other family is not this one
  expect(await openRequests(rig.service().view('board'), 'accounts.r5-approval:', ['notice'])).toEqual([]);
  // ending each from the id it was found by finishes both halves, and leaves the other family alone
  for (const each of found) await closeRequest(view, each.key, { reason: 'source-gone' }, `r5-restart-${each.key}`);
  expect(await openRequests(view, 'accounts.r5-approval:', ['notice'])).toEqual([]);
  expect(await open(oneOffKey('accounts.r5-other:x'))).toBeDefined();
});

test('a form reply is checked for its shape and every member before an optional field may be empty', async () => {
  const t = await makeTopic();
  const fields = [
    { id: 'region', type: 'many', label: 'Region', required: false, options: [{ label: 'EU' }, { label: 'US' }] },
    { id: 'note', type: 'one', label: 'Note', required: false, options: [{ label: 'A' }, { label: 'B' }] },
  ];
  const ask = async (values: unknown, requestId: string) => {
    const a = await makeAgenda(t.id, [{ action: { type: 'form', fields }, after: 'Continues.' }]);
    return await send(
      'POST',
      `/v1/agendas/${a.id}/answer`,
      human,
      { etag: a.etag, reply: { type: 'form', values } },
      requestId,
    );
  };
  expect((await ask({ region: [' '] }, 'r5-v1')).status).toBe(400);
  expect((await ask({ region: [''] }, 'r5-v2')).status).toBe(400);
  expect((await ask({ region: ['EU', ' '] }, 'r5-v3')).status).toBe(400);
  expect((await ask({ note: [] }, 'r5-v4')).status).toBe(400);
  const none = await ask({}, 'r5-v5');
  expect(none.status).toBe(200);
  expect((await ask({ region: [] }, 'r5-v6')).status).toBe(200);
});
