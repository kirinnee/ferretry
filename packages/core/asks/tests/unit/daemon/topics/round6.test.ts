/**
 * Review round 6 of the topics and agendas (PR 3520), over real SQLite. A one-off request whose create stopped after its topic is
 * finished by the next call for the same key (the topic found, its words written whole again when the retry words it differently);
 * a walk of an agenda list goes on with the filter it began with; an old item reads the same waiting state everywhere and is listed
 * only under the state it is in.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { oneOffHash, oneOffKey, oneOffTopicKey } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const NOW = () => new Date().toISOString();
const FAR = '2099-01-01T00:00:00.000Z';

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown, query: [string, string][] = []) =>
  await call({
    method,
    path,
    query,
    headers: who as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const read = async (path: string, query: [string, string][] = []) =>
  // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
  jsonBody(await send('GET', path, human, undefined, query)) as any;
const owner = () => rig.service().view('asks');
const open = async (key: string) =>
  (
    await rig
      .service()
      .view('accounts')
      .find({ key, state: ['open'], limit: 1 })
  ).rows[0];

test('a one-off whose create stopped after its topic is finished by the retry, and a retry with new words writes them', async () => {
  const key = 'accounts.r6-plan:one';
  const hash = oneOffHash(key);
  // the create that stopped: its topic is made (under its own key) and its agenda never was
  const stopped = await topics.createTopic(
    'accounts',
    { topic: { title: 'Sign-in', premise: 'First wording', context: '', tabs: [] }, urgency: 1 },
    { requestId: `oneoff:${hash}:topic` },
    oneOffTopicKey(key),
  );
  expect(await open(oneOffKey(key))).toBeUndefined();

  const done = await topics.oneOff('accounts', {
    key,
    title: 'Sign-in',
    premise: 'The retry words it differently',
    after: 'Closes with it.',
  });

  // the same topic, its premise now the retry's; the agenda made on it, once
  expect(done.topic).toBe(stopped.id);
  expect((await read(`/v1/topics/${stopped.id}`)).topic.premise).toBe('The retry words it differently');
  expect((await read(`/v1/agendas/${done.agenda}`)).topic).toBe(stopped.id);
  expect(await topics.oneOff('accounts', { key, title: 'x', premise: 'y', after: 'z' })).toEqual(done);

  // a topic left alone and retried with the SAME words changes nothing, and a second retry of new words works too
  const again = 'accounts.r6-plan:two';
  const left = await topics.createTopic(
    'accounts',
    { topic: { title: 'Sign-in', premise: 'Same', context: 'c', tabs: [] }, urgency: 1 },
    { requestId: `oneoff:${oneOffHash(again)}:topic` },
    oneOffTopicKey(again),
  );
  const same = await topics.oneOff('accounts', {
    key: again,
    title: 'Sign-in',
    premise: 'Same',
    context: 'c',
    after: 'Closes with it.',
  });
  expect(same.topic).toBe(left.id);
  expect((await read(`/v1/topics/${left.id}`)).etag).toBe(left.etag);
});

test('a walk of an agenda list with no state goes on with no state: 50 withdrawn newer than an open one', async () => {
  const topic = jsonBody(
    await send('POST', '/v1/topics', agentIn(LEAD), {
      topic: { title: 'Release', premise: 'We ship.', context: '', tabs: [] },
    }),
  ) as { id: string };
  const make = async (title: string) =>
    jsonBody(
      await send('POST', '/v1/agendas', agentIn(LEAD), {
        agenda: {
          title,
          topic: topic.id,
          premise: 'p',
          whereWeAre: 'w',
          rounds: [{ action: { type: 'got-it' }, after: 'Goes on.' }],
          links: { tasks: [], artifacts: [] },
        },
      }),
    ) as { id: string };
  const oldest = await make('Still open');
  for (let n = 0; n < 50; n += 1) {
    const made = await make(`Withdrawn ${n}`);
    await owner().ownerAction(
      { action: 'dismiss', ask: made.id as never },
      { requestId: `r6-d-${made.id}`, by: 'host' },
    );
  }

  const first = await read('/v1/agendas', [['topic', topic.id]]);
  expect(first.agendas).toHaveLength(50);
  expect(first.agendas.every((row: { state: string }) => row.state !== 'open')).toBe(true);
  // the walk the CLI prints (`--before <next>`, no state) reaches the open one; a `closed` state added to it would not
  const second = await read('/v1/agendas', [
    ['topic', topic.id],
    ['before', first.next],
  ]);
  expect(second.agendas.map((row: { id: string }) => row.id)).toEqual([oldest.id]);
  // the closed list goes on from a PLACE, not an id: an id walked into it is refused, never read as one
  const closedOnly = await send('GET', '/v1/agendas', human, undefined, [
    ['topic', topic.id],
    ['state', 'closed'],
    ['before', first.next],
  ]);
  expect(closedOnly.status).toBe(400);
});

test('an old item reads the same waiting state everywhere, and is listed only under the state it is in', async () => {
  const id = await rig
    .service()
    .view('plugin-old')
    .raise(
      { kind: 'notice', title: 'Old', why: 'Because.', about: { kind: 'machine' }, raisedBy: 'daemon' },
      { requestId: 'r6-old' },
    );
  await owner().ownerAction(
    { action: 'snooze', ask: id as never, until: FAR as never },
    { requestId: 'r6-old-snooze', by: 'host' },
  );

  // the detail, the topic's list and the legacy summary all say it is snoozed
  expect((await read(`/v1/agendas/${id}`)).waiting).toBe('snoozed');
  const listed = await read('/v1/agendas', [['topic', id]]);
  expect(listed.agendas).toMatchObject([{ id, state: 'open', waiting: 'snoozed' }]);
  expect((await read(`/v1/topics/${id}`)).agendas).toMatchObject([{ id, waiting: 'snoozed' }]);

  // asked for another state, the open item is not a row of it, on the first page or any
  for (const state of ['answered', 'closed', 'dismissed']) {
    expect(
      (
        await read('/v1/agendas', [
          ['topic', id],
          ['state', state],
        ])
      ).agendas,
    ).toEqual([]);
  }
  expect(
    (
      await read('/v1/agendas', [
        ['topic', id],
        ['state', 'open'],
      ])
    ).agendas,
  ).toHaveLength(1);

  // once it is closed it is listed under its own state, and no longer under open
  await owner().ownerAction({ action: 'dismiss', ask: id as never }, { requestId: 'r6-old-dismiss', by: 'host' });
  expect(
    (
      await read('/v1/agendas', [
        ['topic', id],
        ['state', 'open'],
      ])
    ).agendas,
  ).toEqual([]);
  expect(
    (
      await read('/v1/agendas', [
        ['topic', id],
        ['state', 'closed'],
      ])
    ).agendas,
  ).toMatchObject([{ id }]);
  expect(
    (
      await read('/v1/agendas', [
        ['topic', id],
        ['state', 'dismissed'],
      ])
    ).agendas,
  ).toMatchObject([{ id }]);
  expect((await read(`/v1/agendas/${id}`)).state).toBe('dismissed');
  // a topic read of an item that is not open lists no open agenda for it
  expect((await read(`/v1/topics/${id}`)).agendas).toEqual([]);
});
