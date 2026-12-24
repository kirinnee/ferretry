import { afterAll, beforeAll, expect, test } from 'bun:test';
import { type AgendaCreate, type AskId, AskRefusedError } from '../../../../contract/v2/index.ts';
import { TopicFieldsService } from '../../../../daemon/lib/topics/fields.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
let fields: TopicFieldsService;
const NOW = '2026-12-19T17:00:00.000Z';
const deps = () => ({
  store: rig.store(),
  asks: rig.service(),
  clock: { now: () => NOW },
  publish: { changed: () => {} },
});
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({ ...deps(), activity: () => 'unavailable' });
  fields = new TopicFieldsService({ ...deps(), topics });
});
afterAll(async () => await rig.dispose());
const meta = () => ({ requestId: crypto.randomUUID() });
const refused = async (promise: Promise<unknown>, words?: string): Promise<void> => {
  const error: unknown = await promise.then(
    () => undefined,
    error => error,
  );
  expect(error).toBeInstanceOf(Error);
  if (words !== undefined) expect((error as Error).message).toContain(words);
};

/** A topic the OWNER made: the board is neither its raiser nor its lead. */
const topic = async () =>
  await topics.createTopic('asks', { topic: { title: 'T', premise: 'P', tabs: [] } }, { ...meta(), by: 'host' });

const agenda = (
  on: AskId,
  title = 'How should this topic run?',
  ids: readonly string[] = ['own', 'ask'],
): AgendaCreate => ({
  agenda: {
    title,
    topic: on,
    premise: 'One answer, once.',
    context: '',
    whereWeAre: 'No answer yet.',
    rounds: [
      {
        action: {
          type: 'choice',
          options: ids.map(id => ({ id, label: id === 'own' ? 'Keep going on its own' : `Option ${id}` })),
          recommended: ids[0] as string,
          why: 'It is the recommendation.',
        },
        after: 'The answer is the topic’s word.',
      },
    ],
    links: { tasks: [], artifacts: [] },
  },
  urgency: 1,
});

test('a plugin raises an agenda on a topic that is the owner’s, once per key whatever a second raise says', async () => {
  const made = await topic();
  const first = await topics.raiseAgenda('board', agenda(made.id), {
    ...meta(),
    raiseKey: `board.autonomy:${made.id}`,
  });
  // A second task asks the same question in other words, under a new request id: it finds the agenda, and never conflicts.
  const second = await topics.raiseAgenda('board', agenda(made.id, 'Another title'), {
    ...meta(),
    raiseKey: `board.autonomy:${made.id}`,
  });

  expect(second).toBe(first);
  const read = await topics.readTopic(made.id, { existing: false });
  expect(read?.agendas.map(each => each.id)).toEqual([first]);
  const key = await rig.store().keyed('board', `board.autonomy:${made.id}`);
  expect(key?.kind).toBe('agenda');
  expect(key?.raiser).toBe('board');
});

test('an agenda raise names its key, and the topic must be an open topic', async () => {
  const made = await topic();
  await refused(topics.raiseAgenda('board', agenda(made.id), meta()), 'raiseKey');
  await refused(
    topics.raiseAgenda('board', agenda('A99999' as AskId), { ...meta(), raiseKey: 'board.spec:F1:v1' }),
    'A99999',
  );
});

test('a raise that lost a race to its own copy answers the agenda the copy made; any other refusal stands', async () => {
  const made = await topic();
  const key = { ...meta(), raiseKey: `board.spec:F1:v1:${made.id}` };
  const real = topics.createAgenda.bind(topics);
  let tried = 0;
  topics.createAgenda = async (...args) => {
    tried += 1;
    await real(...args);
    // The copy committed first: this insert is refused as the full-board guard refuses a taken key.
    throw new AskRefusedError('already has the most open asks it may (20)', 'full');
  };
  try {
    const raced = await topics.raiseAgenda('board', agenda(made.id), key);
    expect(tried).toBe(1);
    expect((await rig.store().keyed('board', key.raiseKey))?.id).toBeDefined();
    expect(raced).toBe((await topics.readTopic(made.id, { existing: false }))?.agendas[0]?.id as never);
    topics.createAgenda = async () => {
      throw new AskRefusedError('too big', 'too_large');
    };
    await refused(
      topics.raiseAgenda('board', agenda(made.id), { ...meta(), raiseKey: `board.spec:F2:v1:${made.id}` }),
      'too big',
    );
    topics.createAgenda = async () => {
      throw new AskRefusedError('full', 'full');
    };
    await refused(
      topics.raiseAgenda('board', agenda(made.id), { ...meta(), raiseKey: `board.spec:F3:v1:${made.id}` }),
      'full',
    );
  } finally {
    topics.createAgenda = real;
  }
});

test('only a plugin acting as itself may write on a topic that is not its own: a ferret that is not the lead may not', async () => {
  const made = await topic();
  await refused(
    topics.createAgenda('asks', agenda(made.id), { ...meta(), by: 'f-stranger' }, 'f.key'),
    'neither the owner nor the lead',
  );
  // The plugin flag alone is not enough: a write BY a ferret through a transport is still the ferret's.
  await refused(
    topics.createAgenda('asks', agenda(made.id), { ...meta(), by: 'f-stranger' }, 'f.key2', undefined, {
      plugin: true,
    }),
    'neither the owner nor the lead',
  );
});

test('the owner’s answer to an autonomy AGENDA is the proof setTopicAutonomy needs, and only that option grants', async () => {
  const made = await topic();
  const key = `board.autonomy:${made.id}`;
  const id = await topics.raiseAgenda('board', agenda(made.id), { ...meta(), raiseKey: key });
  const view = rig.service().view('board');
  const read = await topics.readAgenda(id, { existing: false });
  if (read === undefined) throw new Error('no agenda');
  // The answer is recorded by Asks BEFORE the board is asked to write anything from it.
  await topics.answerAgenda(
    'asks',
    id,
    { etag: read.etag, reply: { type: 'choice', choice: 'own' } },
    { ...meta(), by: 'host' },
  );
  const answer = (await view.answers({ ask: id })).rows[0];
  if (answer === undefined) throw new Error('the answer was not recorded');

  await refused(
    fields.setTopicAutonomy('board', made.id, 'ask', { answerId: answer.answerId }, meta()),
    'chosen option',
  );
  await fields.setTopicAutonomy('board', made.id, 'own', { answerId: answer.answerId }, meta());

  expect((await fields.topicFields(made.id))?.autonomy).toBe('own');
});

test('an agenda answer grants nothing when the agenda has no such option now, no document, or an unreadable one', async () => {
  const made = await topic();
  const real = rig.store();
  const key = `board.autonomy:${made.id}:r2`;
  const id = await topics.raiseAgenda('board', agenda(made.id, 'Other', ['own', 'later-on']), {
    ...meta(),
    raiseKey: key,
  });
  const read = await topics.readAgenda(id, { existing: false });
  if (read === undefined) throw new Error('no agenda');
  await topics.answerAgenda(
    'asks',
    id,
    { etag: read.etag, reply: { type: 'choice', choice: 'own' } },
    { ...meta(), by: 'host' },
  );
  const answer = (await rig.service().view('board').answers({ ask: id })).rows[0];
  if (answer === undefined) throw new Error('the answer was not recorded');
  const proof = { answerId: answer.answerId };
  const body = (rounds: unknown) => ({ body_json: JSON.stringify({ rounds }) });
  const through = (object: unknown) =>
    new TopicFieldsService({
      ...deps(),
      topics,
      store: {
        one: async (plan: { sql: string }) =>
          plan.sql.includes('FROM ask_objects') ? object : await real.one(plan as never),
        ask: real.ask.bind(real),
        commit: real.commit.bind(real),
      } as never,
    });
  const noOption = body([{ action: { type: 'choice', options: [{ id: 'later-on' }] } }]);
  const notAChoice = body([{ action: { type: 'got-it' } }]);

  for (const object of [undefined, noOption, notAChoice, { body_json: '{"rounds":"nope"}' }, body([])])
    await refused(through(object).setTopicAutonomy('board', made.id, 'own', proof, meta()), 'chosen option');
});

test('a held change is opened, never answered: a choice is refused and the ask stays open, and any other kernel ask answers', async () => {
  const made = await topic();
  const held = await topics.raiseAgenda('kernel', agenda(made.id, 'Held change to voice.yaml'), {
    ...meta(),
    raiseKey: 'config-held:0a1b2c3d4e5f60718293a4b5',
  });
  const plain = await topics.raiseAgenda('kernel', agenda(made.id, 'Another kernel ask'), {
    ...meta(),
    raiseKey: 'kernel.other:1',
  });
  const read = async (id: AskId) => {
    const found = await topics.readAgenda(id, { existing: false });
    if (found === undefined) throw new Error('no agenda');
    return found;
  };

  await refused(
    topics.answerAgenda(
      'asks',
      held,
      { etag: (await read(held)).etag, reply: { type: 'choice', choice: 'ask' } },
      { ...meta(), by: 'host' },
    ),
    'Open Settings › Files',
  );
  expect((await read(held)).state).toBe('open');
  await topics.answerAgenda(
    'asks',
    plain,
    { etag: (await read(plain)).etag, reply: { type: 'choice', choice: 'ask' } },
    { ...meta(), by: 'host' },
  );
  expect((await read(plain)).state).not.toBe('open');
});
