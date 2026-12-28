import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TopicFieldsService } from '../../../../daemon/lib/topics/fields.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
let fields: TopicFieldsService;
const published: string[] = [];
const NOW = '2026-12-19T17:00:00.000Z';
const make = (overrides: Partial<ConstructorParameters<typeof TopicFieldsService>[0]> = {}) =>
  new TopicFieldsService({
    store: rig.store(),
    topics,
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: {
      changed: ({ ask }) => {
        published.push(ask);
      },
    },
    ...overrides,
  });
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => {} },
    activity: () => 'unavailable',
  });
  fields = make();
});
afterAll(async () => await rig.dispose());
const meta = () => ({ requestId: crypto.randomUUID() });
// Await worker replies before entering a synchronous matcher: Bun's rejects.toThrow blocks worker messages.
const refused = async (promise: Promise<unknown>, words?: string): Promise<void> => {
  const error: unknown = await promise.then(
    () => undefined,
    error => error,
  );
  expect(error).toBeInstanceOf(Error);
  if (words !== undefined) expect((error as Error).message).toContain(words);
};
const topic = async (autonomy?: 'own' | 'ask') =>
  await topics.createTopic(
    'asks',
    {
      topic: {
        title: 'T',
        premise: 'P',
        tabs: [],
        pinned: [{ id: 'idea', text: 'Keep it' }],
        ...(autonomy === undefined ? {} : { autonomy }),
      },
    },
    { ...meta(), by: 'host' },
  );
const proofFor = async (id: string, label = 'Keep going on its own', suffix = '') => {
  const view = rig.service().view('board');
  const ask = await view.raise(
    {
      kind: 'choice',
      title: 'Autonomy?',
      why: 'Choose how to work.',
      raisedBy: 'daemon',
      options: [{ label: 'Keep going on its own' }, { label: 'Ask me every time' }],
    },
    { ...meta(), raiseKey: `board.autonomy:${id}${suffix}` },
  );
  await rig
    .service()
    .answer('asks', ask, { effect: 'choose', choice: label, version: 1 }, { ...meta(), by: 'device:phone' });
  const answer = (await view.answers({ ask })).rows[0];
  if (answer === undefined) throw new Error('the owner answer was not stored');
  return { answerId: answer.answerId };
};

test('plugins read live topic fields; archived, missing and old non-topics return undefined', async () => {
  const made = await topic();
  expect(await fields.topicFields(made.id)).toEqual({
    title: 'T',
    autonomy: undefined,
    pinned: [{ id: 'idea', text: 'Keep it' }],
  });
  expect(await fields.topicFields('A99999' as never)).toBeUndefined();
  const old = await rig
    .service()
    .view('board')
    .raise({ kind: 'notice', title: 'Old', why: 'Old', raisedBy: 'daemon' }, meta());
  expect(await fields.topicFields(old)).toBeUndefined();
  const archived = make({ topics: { readTopic: async () => ({ state: 'archived' }) as never } });
  expect(await archived.topicFields(made.id)).toBeUndefined();
  await refused(fields.topicFields('bad' as never));
});

test('an owner answer grants only its topic, once even after revocation, request sweep and service restart', async () => {
  const made = await topic();
  const proof = await proofFor(made.id, 'Keep going on its own', ':r2');
  await fields.setTopicAutonomy('board', made.id, 'own', proof, meta());
  expect(await fields.topicFields(made.id)).toMatchObject({
    autonomy: 'own',
    pinned: [{ id: 'idea', text: 'Keep it' }],
  });
  const read = await topics.readTopic(made.id, { existing: false });
  if (read === undefined) throw new Error('missing topic');
  // A proof write and an ordinary whole write use the same wording: showing and putting it back is a no-op.
  expect(
    await topics.replaceTopic('asks', made.id, { etag: read.etag, topic: read.topic }, { ...meta(), by: 'host' }),
  ).toEqual({ etag: read.etag, changed: false });
  await topics.replaceTopic(
    'asks',
    made.id,
    { etag: read.etag, topic: { ...read.topic, autonomy: 'ask' } },
    { ...meta(), by: 'host' },
  );
  await rig.store().writeIndex([{ sql: 'DELETE FROM requests', params: [] }]);
  await make().setTopicAutonomy('board', made.id, 'own', proof, meta());
  expect((await fields.topicFields(made.id))?.autonomy).toBe('ask');
  await refused(fields.setTopicAutonomy('other', made.id, 'own', proof, meta()), 'already used');
  await refused(fields.setTopicAutonomy('board', made.id, 'ask', proof, meta()), 'already used');
  const another = await topic();
  await refused(fields.setTopicAutonomy('board', another.id, 'own', proof, meta()), 'already used');
  expect(published).toContain(made.id);
});

test('a matching ask answer is recorded even when the topic already has that autonomy', async () => {
  const made = await topic('ask');
  const proof = await proofFor(made.id, 'Ask me every time');
  const before = published.length;
  await fields.setTopicAutonomy('board', made.id, 'ask', proof, meta());
  expect(published.length).toBe(before);
  const read = await topics.readTopic(made.id, { existing: false });
  if (read === undefined) throw new Error('missing topic');
  expect(read?.etag).toBe(made.etag);
  await topics.replaceTopic(
    'asks',
    made.id,
    { etag: read.etag, topic: { ...read.topic, autonomy: 'own' } },
    { ...meta(), by: 'host' },
  );
  await make().setTopicAutonomy('board', made.id, 'ask', proof, meta());
  expect((await fields.topicFields(made.id))?.autonomy).toBe('own');
});

test('forged, non-owner, pending, wrong-topic and mismatched answers confer no grant', async () => {
  const made = await topic();
  const proof = await proofFor(made.id);
  await refused(fields.setTopicAutonomy('other', made.id, 'own', proof, meta()), 'owner answer');
  await refused(fields.setTopicAutonomy('board', 'A99999' as never, 'own', proof, meta()), 'owner answer');
  await refused(fields.setTopicAutonomy('board', made.id, 'ask', proof, meta()), 'chosen option');
  await refused(
    fields.setTopicAutonomy('board', made.id, 'own', { answerId: `an_${'0'.repeat(24)}` }, meta()),
    'owner answer',
  );
  await refused(fields.setTopicAutonomy('board', made.id, 'own', { answerId: 'bad' }, meta()));
  const accepted = {
    raiser: 'board',
    raise_key: `board.autonomy:${made.id}`,
    by: 'host',
    state: 'answered',
    answer_json: JSON.stringify({ effect: 'choose', choice: 'Keep going on its own' }),
    options_json: JSON.stringify([{ label: 'Keep going on its own' }]),
  };
  for (const bad of [
    { by: 'f-lead' },
    { state: 'open' },
    { raise_key: null },
    { raise_key: `board.autonomy:${made.id}0` },
    { raise_key: `board.autonomy:${made.id}:r0` },
    { answer_json: '{"effect":"done"}' },
    { options_json: null },
  ]) {
    let reads = 0;
    const fake = make({ store: { one: async () => (++reads === 1 ? undefined : { ...accepted, ...bad }) } as never });
    await refused(fake.setTopicAutonomy('board', made.id, 'own', proof, meta()));
  }
  expect((await fields.topicFields(made.id))?.autonomy).toBeUndefined();
});

test('a verified proof still requires an open real topic and its document', async () => {
  const made = await topic();
  const proof = await proofFor(made.id);
  const real = rig.store();
  for (const row of [undefined, { kind: 'notice', state: 'open' }, { kind: 'topic', state: 'archived' }]) {
    const fake = make({ store: { one: real.one.bind(real), ask: async () => row } as never });
    await refused(fake.setTopicAutonomy('board', made.id, 'own', proof, meta()), 'no ask');
  }
  const fake = make({
    store: {
      one: async (plan: { sql: string }) =>
        plan.sql.startsWith('SELECT o.ask_id') ? undefined : await real.one(plan as never),
      ask: real.ask.bind(real),
    } as never,
  });
  await refused(fake.setTopicAutonomy('board', made.id, 'own', proof, meta()), 'no document');
  const huge = make({
    store: {
      one: async (plan: { sql: string }) =>
        plan.sql.startsWith('SELECT o.ask_id')
          ? {
              body_json: JSON.stringify({
                tabs: [{ id: 'big', title: 'Big', type: 'text', body: '"'.repeat(200_000) }],
              }),
            }
          : await real.one(plan as never),
      ask: real.ask.bind(real),
    } as never,
  });
  await refused(huge.setTopicAutonomy('board', made.id, 'own', proof, meta()), 'weigh');
});
