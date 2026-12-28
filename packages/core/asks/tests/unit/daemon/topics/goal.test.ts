/** The goal of a topic: kept by a write that does not name it, on every way a topic is written, and readable by the build of before it. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type TopicBodyInput, TopicBodySchema, TopicReadSchema } from '../../../../contract/v2/index.ts';
import { TopicFieldsService } from '../../../../daemon/lib/topics/fields.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
const clock = { now: () => '2026-12-28T07:00:00.000Z' };
const publish = { changed: () => undefined };
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish,
    activity: () => 'unavailable',
  });
});
afterAll(async () => await rig.dispose());

const host = () => ({ requestId: crypto.randomUUID(), by: 'host' });
const words = { title: 'The garden', premise: 'It grows.', tabs: [] };
const make = async (topic: TopicBodyInput) => await topics.createTopic('asks', { topic }, host());
const readOf = async (id: string) => {
  const read = await topics.readTopic(id as never, { existing: true });
  if (read === undefined) throw new Error(`no topic ${id}`);
  return read;
};
const put = async (id: string, topic: TopicBodyInput) =>
  await topics.replaceTopic('asks', id as never, { etag: (await readOf(id)).etag, topic }, host());
const GOAL = 'Beans all summer, with no water from the tap.';

describe('the goal of a topic', () => {
  test('is one optional line of at most 200 letters', () => {
    expect(TopicBodySchema.parse(words)).not.toHaveProperty('goal');
    expect(TopicBodySchema.parse({ ...words, goal: `  ${'x'.repeat(200)} ` }).goal).toHaveLength(200);
    for (const goal of ['x'.repeat(201), 'one\ntwo', 'a\u0000b'])
      expect(TopicBodySchema.safeParse({ ...words, goal }).success).toBe(false);
  });

  test('is read beside the topic, so an app of before still reads the topic it knows', async () => {
    const made = await make({ ...words, goal: GOAL });
    const read = await readOf(made.id);
    expect(read.goal).toBe(GOAL);
    expect(read.topic).toEqual({ ...words, context: '', pinned: [] });
    expect(TopicReadSchema.parse(read).goal).toBe(GOAL);
    expect(await readOf((await make(words)).id)).not.toHaveProperty('goal');
  });

  test('a write that leaves it out keeps it, an empty one takes it away, and the version before still has it', async () => {
    const { id } = await make({ ...words, goal: GOAL });
    expect((await put(id, words)).changed).toBe(false);
    expect((await put(id, { ...words, premise: 'It grows well.' })).changed).toBe(true);
    expect((await readOf(id)).goal).toBe(GOAL);
    expect((await put(id, { ...words, premise: 'It grows well.', goal: '' })).changed).toBe(true);
    expect(await readOf(id)).not.toHaveProperty('goal');
    const before = await topics.previousTopic(id);
    expect(before?.goal).toBe(GOAL);
    expect(before?.topic).not.toHaveProperty('goal');
    expect((await put(id, { ...words, premise: 'It grows well.', goal: 'Beans.' })).changed).toBe(true);
    expect((await readOf(id)).goal).toBe('Beans.');
    expect(await topics.previousTopic(id)).not.toHaveProperty('goal');
  });

  test('stays when the owner lets the topic go on by itself', async () => {
    const { id } = await make({ ...words, goal: GOAL });
    const options = [{ label: 'Keep going on its own' }, { label: 'Ask me every time' }];
    const view = rig.service().view('board');
    const ask = await view.raise(
      { kind: 'choice', title: 'On its own?', why: 'Choose.', raisedBy: 'daemon', options },
      { requestId: crypto.randomUUID(), raiseKey: `board.autonomy:${id}` },
    );
    const answer = { effect: 'choose', choice: 'Keep going on its own', version: 1 } as const;
    await rig.service().answer('asks', ask, answer, { requestId: crypto.randomUUID(), by: 'device:phone' });
    const answerId = (await view.answers({ ask })).rows[0]?.answerId ?? '';
    const fields = new TopicFieldsService({ store: rig.store(), topics, asks: rig.service(), clock, publish });
    await fields.setTopicAutonomy('board', id, 'own', { answerId }, { requestId: crypto.randomUUID() });
    const read = await readOf(id);
    expect([read.goal, read.topic.autonomy]).toEqual([GOAL, 'own']);
  });

  test('an old item that is a topic holds one too', async () => {
    const id = await rig
      .service()
      .view('plugin-old')
      .raise({ kind: 'notice', title: 'Old', why: 'Old.', raisedBy: 'daemon' }, { requestId: 'goal-old' });
    const old = { title: 'Old', premise: 'Old.', tabs: [] };
    const write = async (topic: TopicBodyInput) => {
      const { etag } = await readOf(id);
      return await topics.replaceTopic('plugin-old', id, { etag, topic }, { requestId: crypto.randomUUID() });
    };
    expect((await write({ ...old, goal: GOAL })).changed).toBe(true);
    expect((await write(old)).changed).toBe(false);
    expect((await write({ ...old, premise: 'New.' })).changed).toBe(true);
    expect((await readOf(id)).goal).toBe(GOAL);
    expect((await write({ ...old, premise: 'New.', goal: '' })).changed).toBe(true);
    expect(await readOf(id)).not.toHaveProperty('goal');
  });

  test('a build of before reads the stored topic: it knows every key, and writes the row’s own words over the one that holds the goal', async () => {
    const { id } = await make({ ...words, goal: GOAL });
    const row = await rig.store().one<{ body_json: string }>({
      sql: 'SELECT body_json FROM ask_objects WHERE ask_id = ?',
      params: [Number(id.slice(1))],
    });
    const stored = JSON.parse(row?.body_json ?? '{}') as Record<string, unknown>;
    const known = ['title', 'premise', 'context', 'tabs', 'autonomy', 'pinned'];
    expect(Object.keys(stored).filter(key => !known.includes(key))).toEqual([]);
    const { goal, ...asBefore } = TopicBodySchema.parse({ ...stored, title: 'T', premise: 'P', context: '' });
    expect([goal, asBefore.premise]).toEqual([undefined, 'P']);
  });
});
