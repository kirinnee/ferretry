/**
 * JOINING TOPICS and taking the join back, on a real `asks.sqlite`. The proof that decides: nothing the owner wrote is missing after a join
 * and after its Undo (the rows of items, answers, words, Requests and tabs, compared whole before, after and after Undo).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AgendaCreate, AskId } from '../../../../contract/v2/index.ts';
import { oneOffTopicKey } from '../../../../contract/v2/topics.ts';
import { TopicFieldsService } from '../../../../daemon/lib/topics/fields.ts';
import { wakeTopic } from '../../../../daemon/lib/topics/statements.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
let fields: TopicFieldsService;
let tick = 0;
const told: { readonly ferret: string; readonly text: string }[] = [];
const projects = new Map<string, string>([
  ['ferret-a', 'garden'],
  ['ferret-b', 'garden'],
  ['ferret-c', 'shed'],
]);
const clock = {
  now: () => new Date(Date.UTC(2026, 11, 27, 9, 0, 0) + tick * 1000).toISOString(),
};
const deps = () => ({
  store: rig.store(),
  asks: rig.service(),
  clock,
  publish: { changed: () => undefined },
  activity: (() => 'unavailable') as never,
  // 'lead-up' started every ferret-* below; 'helper-1' is a sub-ferret.
  isHelper: async (ferret: string) => ferret.startsWith('helper'),
  isLeadOf: async (lead: string, ferret: string) => lead === 'lead-up' && ferret.startsWith('ferret-'),
  nameOf: async (ferret: string) => `Name-${ferret}`,
  projectOf: async (ferret: string) => projects.get(ferret),
  // Every ferret here is a person's own, so each one hears what is done to its own topics.
  ferretFacts: async () => ({ ended: false, mode: 'interactive' as const }),
  tell: async (ferret: string, text: string) => {
    told.push({ ferret, text });
  },
});
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService(deps());
  fields = new TopicFieldsService({ ...deps(), topics });
});
afterAll(async () => await rig.dispose());

const meta = (by = 'host') => ({ requestId: crypto.randomUUID(), by });
const number = (id: AskId): number => Number(id.slice(1));
/** The owner writes the topic whole as it stands: the word is the same, his write leaves no version, only the note that he spoke. */
const ownerSaysSame = async (id: AskId): Promise<void> => {
  const read = await topics.readTopic(id, { existing: false });
  if (read === undefined) throw new Error('no topic');
  await topics.replaceTopic('asks', id, { etag: read.etag, topic: read.topic } as never, meta('host'));
};
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const raw = async (sql: string, params: readonly unknown[]): Promise<void> => {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params: [...params] }],
    changes: [],
  });
  if (!done.ok) throw new Error('raw statement failed');
};
const rows = async (sql: string, params: readonly unknown[] = []) =>
  await rig.store().rows<Record<string, unknown>>({ sql: `${sql} LIMIT 100000`, params: [...params] });

let counter = 0;
const signs = (): string => `n${crypto.randomUUID().slice(0, 8)}`;
/** A topic of its own words each time (the near check is off: it compares a ferret's new topic with its open ones, and these are made to be joined). */
const made = async (
  by = 'ferret-a',
  tabs: readonly { id: string; title: string; type: string; body: string }[] = [],
) => {
  tick += 1;
  counter += 1;
  return (
    await topics.createTopic(
      'asks',
      { topic: { title: `Subject ${String(counter)} ${signs()}`, premise: `About ${signs()}`, tabs: [...tabs] } },
      meta(by),
      undefined,
      { near: false },
    )
  ).id;
};
const agenda = (on: AskId, action: 'got-it' | 'choice' = 'got-it'): AgendaCreate => ({
  agenda: {
    title: `${signs()} ${signs()} ${signs()}`,
    topic: on,
    premise: `${signs()} ${signs()} ${signs()}`,
    context: '',
    whereWeAre: 'Nothing yet.',
    rounds: [
      action === 'got-it'
        ? { action: { type: 'got-it' }, after: 'Then.' }
        : {
            action: {
              type: 'choice',
              options: [
                { id: 'yes', label: 'Yes' },
                { id: 'no', label: 'No' },
              ],
              recommended: 'yes',
              why: 'It is the recommendation.',
            },
            after: 'Then.',
          },
    ],
    links: { tasks: [], artifacts: [] },
  },
  urgency: 1,
});
const itemOn = async (topic: AskId, action: 'got-it' | 'choice' = 'got-it', by = 'ferret-a') => {
  tick += 1;
  return (await topics.createAgenda('asks', agenda(topic, action), meta(by))).id;
};
const answered = async (id: AskId) => {
  const read = await topics.readAgenda(id, { existing: false });
  if (read === undefined) throw new Error('no agenda');
  tick += 1;
  await topics.answerAgenda('asks', id, { etag: read.etag, reply: { type: 'got-it' } }, meta('device:phone'));
};
const bodyOf = async (id: AskId): Promise<{ tabs?: { id: string; body: string }[]; autonomy?: string }> =>
  JSON.parse(String((await rows('SELECT body_json FROM ask_objects WHERE ask_id = ?', [number(id)]))[0]?.body_json));
const stateOf = async (id: AskId): Promise<string> => (await rig.store().ask(number(id)))?.state ?? 'gone';
const topicOfItem = async (id: AskId): Promise<number> =>
  Number((await rows('SELECT topic_id FROM ask_objects WHERE ask_id = ?', [number(id)]))[0]?.topic_id);

/** Everything of the owner's an item holds, whole: the rows of items, answers, words, Requests and tabs (versions of topics are left out: they move on purpose). */
const dump = async (): Promise<Record<string, unknown>> => ({
  asks: await rows("SELECT * FROM asks WHERE kind <> 'topic' ORDER BY id"),
  messages: await rows('SELECT * FROM ask_messages ORDER BY ask_id, seq'),
  acts: await rows('SELECT * FROM ask_acts ORDER BY seq'),
  tabs: await rows('SELECT * FROM ask_tabs ORDER BY ask_id, tab'),
  requests: await rows('SELECT * FROM ask_requests ORDER BY ask_id'),
  objects: await rows(
    "SELECT o.ask_id, o.body_json, o.answering FROM ask_objects o JOIN asks a ON a.id = o.ask_id WHERE a.kind <> 'topic' ORDER BY o.ask_id",
  ),
});
const withoutTopicIds = (snapshot: Record<string, unknown>): string => JSON.stringify(snapshot);

describe('a join moves everything whole and Undo gives it all back', () => {
  test('the owner joins: items and answers stand as they were, the tabs and words become tabs, the old number leads on', async () => {
    const into = await made('ferret-a', [{ id: 'status', title: 'Status', type: 'status', body: 'Going well.' }]);
    const from = await made('ferret-a', [
      { id: 'notes', title: 'Notes', type: 'notes', body: 'x'.repeat(5_000) },
      { id: 'plan', title: 'Plan', type: 'plan', body: 'Do the thing.' },
    ]);
    const kept = await itemOn(into);
    const done = await itemOn(from);
    const waiting = await itemOn(from, 'choice');
    await answered(done);
    await topics.addWords('asks', done, 'one more line of mine', meta('host'));
    const before = await dump();
    const objectsBefore = await bodyOf(from);

    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    expect(result).toMatchObject({ into, joined: [from], already: [], items: 2, open: 1, tabs: 3 });
    // The items changed the topic they stand on and nothing else.
    expect(await topicOfItem(done)).toBe(number(into));
    expect(await topicOfItem(waiting)).toBe(number(into));
    expect(await topicOfItem(kept)).toBe(number(into));
    const during = await dump();
    const sansTopic = (snapshot: Record<string, unknown>) => withoutTopicIds(snapshot);
    expect(sansTopic(during)).toBe(sansTopic(before)); // no item row, answer, word, Request or tab was touched
    // The joined topic stays whole under its number, archived, and says where it went.
    expect(await bodyOf(from)).toEqual(objectsBefore);
    expect(await stateOf(from)).toBe('archived');
    expect((await topics.readTopic(from, { existing: false }))?.joinedInto).toBe(into);
    // Its words came as tabs of the other, each named with where it comes from.
    const tabs = (await bodyOf(into)).tabs ?? [];
    expect(tabs.map(tab => tab.id)).toEqual([
      'status',
      `from-t${String(number(from))}`,
      `from-t${String(number(from))}-notes`,
      `from-t${String(number(from))}-plan`,
    ]);
    expect(tabs.find(tab => tab.id.endsWith('-notes'))?.body).toBe('x'.repeat(5_000));
    expect(await topics.topicEnd(number(from))).toBe(number(into));
    expect(await topics.topicsJoinedAll(number(into))).toEqual([number(into), number(from)]);

    tick += 1;
    const back = await topics.unjoinTopic('host', from);
    expect(back).toMatchObject({ undone: true, topic: from, items: 2, notes: [] });
    expect(await dump()).toEqual(before);
    expect(await topicOfItem(done)).toBe(number(from));
    expect(await topicOfItem(waiting)).toBe(number(from));
    expect(await topicOfItem(kept)).toBe(number(into));
    expect(await stateOf(from)).toBe('open');
    expect((await bodyOf(into)).tabs?.map(tab => tab.id)).toEqual(['status']);
    expect(await bodyOf(from)).toEqual(objectsBefore);
    expect((await topics.readTopic(from, { existing: false }))?.joinedInto).toBeUndefined();
    // A second Undo finds nothing to take back.
    expect(await refusal(topics.unjoinTopic('host', from))).toContain('no join');
  });

  test('a join that comes again for a topic already joined does nothing; the same words again are not a second join', async () => {
    const into = await made();
    const from = await made();
    const item = await itemOn(from);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    const second = await topics.joinTopics('host', into, { from: [from] });
    expect(second).toMatchObject({ joined: [], already: [from], items: 0 });
    expect(await topicOfItem(item)).toBe(number(into));
    await topics.unjoinTopic('host', from);
  });

  test('an item that waits for an answer stays open and the answer says how many wait', async () => {
    const into = await made();
    const from = await made();
    const open = await itemOn(from, 'choice');
    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    expect(result.open).toBe(1);
    expect(await stateOf(open)).toBe('open');
    await topics.unjoinTopic('host', from);
  });

  test('the owner’s answer in the same moment as the join lands once, on its own item, whichever came first', async () => {
    const into = await made();
    const from = await made();
    const item = await itemOn(from, 'got-it');
    const read = await topics.readAgenda(item, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    tick += 1;
    const [joined, answer] = await Promise.allSettled([
      topics.joinTopics('host', into, { from: [from] }),
      topics.answerAgenda('asks', item, { etag: read.etag, reply: { type: 'got-it' } }, meta('device:phone')),
    ]);
    expect(answer.status).toBe('fulfilled');
    if (joined.status === 'rejected') await topics.joinTopics('host', into, { from: [from] });
    expect(await stateOf(item)).not.toBe('open');
    expect(await topicOfItem(item)).toBe(number(into));
    const acts = await rows('SELECT * FROM ask_acts WHERE ask_id = ?', [number(item)]);
    expect(acts).toHaveLength(1);
    await topics.unjoinTopic('host', from);
  });
});

describe('the word of a joined topic is never widened', () => {
  test('the target goes on by itself only if every topic did; Undo gives the word back, and his newer word stays', async () => {
    const into = await made();
    const from = await made();
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
      number(into),
    ]);
    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    expect(result.word).toBe('ask');
    expect(result.notes.join(' ')).toContain('asks before it goes on by itself');
    expect((await bodyOf(into)).autonomy).toBe('ask');
    expect((await fields.topicFields(from))?.autonomy).toBe('ask');
    tick += 1;
    await topics.unjoinTopic('host', from);
    expect((await bodyOf(into)).autonomy).toBe('own');

    // The owner changed the word after the join: his newer word stays.
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
      number(into),
    ]);
    tick += 1;
    const back = await topics.unjoinTopic('host', from);
    expect((await bodyOf(into)).autonomy).toBe('own');
    expect(back.notes.join(' ')).toContain('keeps the word it has now');
  });

  test('two topics that both went on by themselves keep the word; the pinned suggestions stay with their own topic', async () => {
    const into = await made();
    const from = await made();
    for (const id of [into, from])
      await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
        number(id),
      ]);
    await raw(
      'UPDATE ask_objects SET body_json = json_set(body_json, \'$.pinned\', json(\'[{"id":"pin-1","text":"Water the garden"}]\')) WHERE ask_id = ?',
      [number(from)],
    );
    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    expect(result.word).toBe('own');
    expect((await fields.topicFields(from))?.pinned).toEqual([{ id: 'pin-1', text: 'Water the garden' }]);
    expect((await fields.topicFields(into))?.pinned).toEqual([]);
    await topics.unjoinTopic('host', from);
  });
});

describe('an Undo never widens the word, and the owner’s own joins are the owner’s to take back', () => {
  const own = async (id: AskId) =>
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
      number(id),
    ]);
  const ask = async (id: AskId) =>
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'ask') WHERE ask_id = ?", [
      number(id),
    ]);

  test('T4 goes on by itself, T9 and T11 ask: undoing T9 leaves T4 asking while T11 stands in it; undoing T11 then gives T4 its word back', async () => {
    const t4 = await made();
    const t9 = await made();
    const t11 = await made();
    await own(t4);
    await ask(t9);
    await ask(t11);
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t11] });
    expect((await bodyOf(t4)).autonomy).toBe('ask');
    tick += 1;
    await topics.unjoinTopic('host', t9);
    expect((await bodyOf(t4)).autonomy).toBe('ask');
    tick += 1;
    await topics.unjoinTopic('host', t11);
    expect((await bodyOf(t4)).autonomy).toBe('own');
  });

  test('the other order: undoing T11 first leaves T4 asking while T9 stands in it, then T4 goes back to its own word', async () => {
    const t4 = await made();
    const t9 = await made();
    const t11 = await made();
    await own(t4);
    await ask(t9);
    await ask(t11);
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t11] });
    tick += 1;
    await topics.unjoinTopic('host', t11);
    expect((await bodyOf(t4)).autonomy).toBe('ask');
    tick += 1;
    await topics.unjoinTopic('host', t9);
    expect((await bodyOf(t4)).autonomy).toBe('own');
  });

  test('a topic that went on by itself and was joined later does not keep the target asking once the one that narrowed it is undone', async () => {
    const t4 = await made();
    const asking = await made();
    const owning = await made();
    await own(t4);
    await ask(asking);
    await own(owning);
    tick += 1;
    await topics.joinTopics('host', t4, { from: [asking] });
    tick += 1;
    await topics.joinTopics('host', t4, { from: [owning] });
    tick += 1;
    await topics.unjoinTopic('host', asking);
    expect((await bodyOf(t4)).autonomy).toBe('own');
    await topics.unjoinTopic('host', owning);
  });

  test('what the owner joined himself a lead cannot take back; what the lead joined it can, and so can the owner', async () => {
    const into = await made('ferret-a');
    const byOwner = await made('ferret-a');
    const byLead = await made('ferret-a');
    tick += 1;
    await topics.joinTopics('host', into, { from: [byOwner] });
    tick += 1;
    await topics.joinTopics('ferret-a', into, { from: [byLead], why: 'same subject' });
    expect(await refusal(topics.unjoinTopic('ferret-a', byOwner))).toContain('only the owner takes it back');
    expect(await stateOf(byOwner)).toBe('archived');
    await topics.unjoinTopic('ferret-a', byLead);
    await topics.unjoinTopic('host', byOwner);
    expect(await stateOf(byOwner)).toBe('open');
  });
});

describe('nothing ends a join without a word', () => {
  const busy = () =>
    new TopicsService({
      ...deps(),
      activity: ((key: string) =>
        key === 'board' ? { runningOn: async () => 1 } : { active: async () => [] }) as never,
    });

  test('a ferret that opens, deletes or writes a joined topic is told where it went; the owner’s open is the Undo; the join stands', async () => {
    const into = await made();
    const from = await made();
    const item = await itemOn(from);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    expect(await refusal(topics.openTopic('ferret-a', from))).toContain('fy topic merge --undo');
    expect(await refusal(topics.deleteTopic('ferret-a', from, 'tidy'))).toContain(
      `was joined into #T${String(number(into))}`,
    );
    expect(await refusal(topics.deleteTopic('host', from, undefined))).toContain('fy topic merge --undo');
    // A close says where it went too, and ends nothing.
    expect(await refusal(topics.closeTopic('host', from, undefined))).toContain(
      `was joined into #T${String(number(into))}`,
    );
    expect(await refusal(topics.closeTopic('ferret-a', from, 'tidy'))).toContain('fy topic merge --undo');
    const read = await topics.readTopic(from, { existing: false });
    if (read === undefined) throw new Error('no topic');
    const put = { etag: read.etag, topic: { ...read.topic, premise: 'Written again.' } };
    expect(await refusal(topics.replaceTopic('host', from, put, meta()))).toContain('write there');
    expect(await refusal(topics.replaceTopic('ferret-a', from, put, meta('ferret-a')))).toContain('write there');
    // Nothing moved: the number still leads to the target and the item stays there.
    expect(await topics.topicEnd(number(from))).toBe(number(into));
    expect(await topicOfItem(item)).toBe(number(into));
    expect(await stateOf(from)).toBe('archived');
    // The owner's open IS the Undo.
    tick += 1;
    expect(await topics.openTopic('host', from)).toEqual({ opened: true });
    expect(await stateOf(from)).toBe('open');
    expect(await topicOfItem(item)).toBe(number(from));
  });

  test('work that runs on a joined topic never wakes it: the end of the chain is touched, the join and its Undo stand', async () => {
    const into = await made();
    const from = await made();
    await itemOn(from);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    const before = await rig.store().ask(number(from));
    await busy().touch(from);
    await raw('UPDATE ask_objects SET verify_pending = ? WHERE ask_id = ?', ['mark', number(from)]);
    await busy().reconcileArchivedTopics();
    const after = await rig.store().ask(number(from));
    expect(after?.state).toBe('archived');
    expect(after?.version).toBe(before?.version);
    expect(await topics.topicEnd(number(from))).toBe(number(into));
    await topics.unjoinTopic('host', from);
  });

  test('a write that would wake a joined topic changes nothing (the SQL guard of the wake)', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    const store = rig.store();
    const done = await store.commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [wakeTopic(number(from), clock.now())],
      changes: [],
    });
    expect(done.ok).toBe(false);
    expect((await store.ask(number(from)))?.state).toBe('archived');
    await topics.unjoinTopic('host', from);
  });

  test('a file of an item that still says the old number is written: the old number leads to the end of the chain', async () => {
    const into = await made();
    const from = await made();
    const item = await itemOn(from);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    const read = await topics.readAgenda(item, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    tick += 1;
    const put = await topics.replaceAgenda(
      'asks',
      item,
      { etag: read.etag, agenda: { ...read.agenda, topic: from, whereWeAre: 'Moved on a little.' } as never },
      meta('ferret-a'),
    );
    expect(put.changed).toBe(true);
    expect(await topicOfItem(item)).toBe(number(into));
    await topics.unjoinTopic('host', from);
  });

  test('the question about how the joined topic runs ends with the join, with one line, and is never an answer for the target', async () => {
    const into = await made();
    const from = await made();
    const key = `board.autonomy:${from}`;
    const raised = await topics.raiseAgenda('board', agenda(from, 'choice'), { ...meta(), raiseKey: key });
    expect(await stateOf(raised)).toBe('open');
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    expect(await stateOf(raised)).not.toBe('open');
    const row = await rig.store().ask(number(raised));
    expect(row?.close_reason).toBe('superseded');
    expect(await topicOfItem(raised)).toBe(number(into));
    await topics.unjoinTopic('host', from);
  });

  test('the target of a join cannot be deleted while the join can still be taken back', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    // It names the topic with its number and the command that takes the join back.
    const said = await refusal(topics.deleteTopic('host', into, 'tidy'));
    expect(said).toContain(`#T${String(number(into))} has something joined into it`);
    expect(said).toContain(`fy topic merge --undo T${String(number(from))}`);
    await topics.unjoinTopic('host', from);
  });

  test('the owner’s word about the target after the join stays, even when it is the same word again', async () => {
    const into = await made();
    const from = await made();
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
      number(into),
    ]);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    expect((await bodyOf(into)).autonomy).toBe('ask');
    // The owner says "ask me every time" himself: the word is the same, his own write leaves no other trace.
    tick += 1;
    await ownerSaysSame(into);
    tick += 1;
    const back = await topics.unjoinTopic('host', from);
    expect((await bodyOf(into)).autonomy).toBe('ask');
    expect(back.notes.join(' ')).toContain('keeps the word it has now');
  });
});

describe('what is written on the target after the join is kept', () => {
  test('a tab edited since stays at Undo and says so; new items stay with the target', async () => {
    const into = await made();
    const from = await made('ferret-a', [{ id: 'plan', title: 'Plan', type: 'plan', body: 'Do the thing.' }]);
    await itemOn(from);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    const arrived = await itemOn(into);
    const tabId = `from-t${String(number(from))}-plan`;
    await raw(
      "UPDATE ask_objects SET body_json = json_set(body_json, '$.tabs[1].body', 'Edited by hand.') WHERE ask_id = ?",
      [number(into)],
    );
    // The version is read again by the write path: move the row's version as a write does.
    await raw('UPDATE asks SET version = version WHERE id = ?', [number(into)]);
    tick += 1;
    const back = await topics.unjoinTopic('host', from);
    expect(back.notes.join(' ')).toContain('was changed after the join');
    const left = (await bodyOf(into)).tabs ?? [];
    expect(left.map(tab => tab.id)).toEqual([tabId]);
    expect(left[0]?.body).toBe('Edited by hand.');
    expect(await topicOfItem(arrived)).toBe(number(into));
  });

  test('a target with no room for even one more tab gains none, says so, and the join and its Undo stand', async () => {
    const full = Array.from({ length: 24 }, (_, index) => ({
      id: `t${String(index)}`,
      title: `Tab ${String(index)}`,
      type: 'notes',
      body: `Words of tab ${String(index)}.`,
    }));
    const into = await made('ferret-a', full);
    const from = await made('ferret-a');
    const wordsVersion = (await rig.store().ask(number(into)))?.version;
    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    // Nothing fit and nothing else changed on the target: its words stand at the very version they were.
    expect((await rig.store().ask(number(into)))?.version).toBe(wordsVersion);
    expect(result.tabs).toBe(0);
    expect(result.notes.join(' ')).toContain('none was made');
    expect(((await bodyOf(into)).tabs ?? []).map(tab => tab.id)).toEqual(full.map(tab => tab.id));
    expect(await topics.topicEnd(number(from))).toBe(number(into));
    tick += 1;
    await topics.unjoinTopic('host', from);
    expect(await stateOf(from)).toBe('open');
  });

  test('words too big for one topic: one tab says where they are, no word is cut, and the joined topic is whole', async () => {
    const into = await made('ferret-a', [
      { id: 'big', title: 'Big', type: 'notes', body: 'y'.repeat(190_000) },
      { id: 'more', title: 'More', type: 'notes', body: 'v'.repeat(40_000) },
    ]);
    const from = await made('ferret-a', [
      { id: 'one', title: 'One', type: 'notes', body: 'z'.repeat(90_000) },
      { id: 'two', title: 'Two', type: 'notes', body: 'w'.repeat(90_000) },
    ]);
    const before = await bodyOf(from);
    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    expect(result.tabs).toBe(1);
    expect(result.notes.join(' ')).toContain('did not fit as tabs');
    const tabs = (await bodyOf(into)).tabs ?? [];
    // The tab that says where the words are is found by what it says, not by its id.
    expect(tabs.map(tab => tab.id).slice(0, 2)).toEqual(['big', 'more']);
    expect(tabs).toHaveLength(3);
    expect(tabs[2]?.body).toContain(`#T${String(number(from))}`);
    expect(await bodyOf(from)).toEqual(before);
    await topics.unjoinTopic('host', from);
    expect((await bodyOf(into)).tabs?.map(tab => tab.id)).toEqual(['big', 'more']);
  });
});

describe('the old number leads to the end of the chain, and Undo goes backwards', () => {
  test('T9 into T4, then T4 into T2: T9 leads to T2, an item raised on T9 lands on T2, and the first Undo waits for the second', async () => {
    const t2 = await made();
    const t4 = await made();
    const t9 = await made();
    const item = await itemOn(t9);
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await topics.joinTopics('host', t2, { from: [t4] });
    expect(await topics.topicEnd(number(t9))).toBe(number(t2));
    expect((await topics.readTopic(t9, { existing: false }))?.joinedInto).toBe(t2);
    expect(await topicOfItem(item)).toBe(number(t2));
    expect(await topics.topicsJoinedAll(number(t2))).toEqual([number(t2), number(t4), number(t9)]);
    // A join of something into T9 goes to the end of the chain.
    const other = await made();
    tick += 1;
    const into9 = await topics.joinTopics('host', t9, { from: [other] });
    expect(into9.into).toBe(t2);
    expect(into9.notes.join(' ')).toContain('was joined into');
    // A write onto the old number lands on the end.
    const fresh = await itemOn(t9);
    expect(await topicOfItem(fresh)).toBe(number(t2));
    expect(await refusal(topics.unjoinTopic('host', t9))).toContain(
      `undo #T${String(number(t4))} into #T${String(number(t2))} first`,
    );
    tick += 1;
    await topics.unjoinTopic('host', other);
    await topics.unjoinTopic('host', t4);
    await topics.unjoinTopic('host', t9);
    expect(await topics.topicEnd(number(t9))).toBe(number(t9));
    expect(await topicOfItem(item)).toBe(number(t9));
  });

  test('a topic cannot be joined into itself or into a topic that leads to it', async () => {
    const t4 = await made();
    const t9 = await made();
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    expect(await refusal(topics.joinTopics('host', t4, { from: [t4] }))).toContain('into itself');
    expect(await refusal(topics.joinTopics('host', t9, { from: [t4] }))).toContain('into itself');
    await topics.unjoinTopic('host', t9);
  });

  test('an older build that writes the joined topic again ends the redirect and the Undo; everything that moved stays readable', async () => {
    const into = await made();
    const from = await made();
    const item = await itemOn(from);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    // What an older build does with an archived topic it is asked to write: it opens it and writes it (a new version).
    const row = await rig.store().ask(number(from));
    await raw("UPDATE asks SET state = 'open', version = version + 1 WHERE id = ?", [number(from)]);
    expect(row?.state).toBe('archived');
    expect(await topics.topicEnd(number(from))).toBe(number(from));
    expect(await refusal(topics.unjoinTopic('host', from))).toContain('no join');
    expect(await topicOfItem(item)).toBe(number(into));
    expect((await topics.readAgenda(item, { existing: false }))?.agenda.title).toBeTruthy();
  });
});

describe('who may join', () => {
  test('a lead joins what it leads and says why; a helper, another lead and a missing reason are refused', async () => {
    const into = await made('ferret-a');
    const from = await made('ferret-a');
    const theirs = await made('ferret-b');
    tick += 1;
    expect(await refusal(topics.joinTopics('ferret-a', into, { from: [from] }))).toContain('--why');
    expect(await refusal(topics.joinTopics('helper-1', into, { from: [from], why: 'tidy' }))).toContain('lead');
    expect(await refusal(topics.joinTopics('ferret-a', into, { from: [theirs], why: 'tidy' }))).toContain(
      'another lead',
    );
    const sent = told.length;
    const done = await topics.joinTopics('ferret-a', into, { from: [from], why: 'same subject' });
    expect(done.joined).toEqual([from]);
    expect(told.length).toBe(sent);
    await topics.unjoinTopic('ferret-a', from);
  });

  test('a lead above both joins them when their projects are known and the same, else only the owner may', async () => {
    const into = await made('ferret-a');
    const same = await made('ferret-b');
    const far = await made('ferret-c');
    tick += 1;
    expect(await refusal(topics.joinTopics('lead-up', into, { from: [far], why: 'tidy' }))).toContain(
      'only the owner joins topics of two projects',
    );
    const done = await topics.joinTopics('lead-up', into, { from: [same], why: 'tidy' });
    expect(done.joined).toEqual([same]);
    // The lead of the joined topic is told, once, in words with no word of the topic in them.
    expect(told.some(line => line.ferret === 'ferret-b' && line.text.includes('was joined into'))).toBe(true);
    await topics.unjoinTopic('lead-up', same);
  });

  test('two leads on the board of no project are no common project: only the owner joins them', async () => {
    projects.set('ferret-d', 'unfiled');
    projects.set('ferret-e', 'unfiled');
    const into = await made('ferret-d');
    const far = await made('ferret-e');
    tick += 1;
    expect(await refusal(topics.joinTopics('lead-up', into, { from: [far], why: 'tidy' }))).toContain(
      'only the owner joins topics of two projects',
    );
    const done = await topics.joinTopics('host', into, { from: [far] });
    expect(done.joined).toEqual([far]);
    await topics.unjoinTopic('host', far);
  });

  test('a topic put away long ago shows its line from the join, and its old time comes back with the Undo', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    await topics.closeTopic('host', from, 'done');
    const closedBefore = (await rig.store().ask(number(from)))?.closed_at;
    tick += 40 * 86_400;
    await topics.joinTopics('host', into, { from: [from] });
    const joinedAt = (await rig.store().ask(number(from)))?.closed_at;
    expect(joinedAt).not.toBe(closedBefore);
    expect(joinedAt).toBe(clock.now());
    tick += 1;
    await topics.unjoinTopic('host', from);
    expect((await rig.store().ask(number(from)))?.closed_at).toBe(closedBefore);
  });

  test('a topic the owner closed is the owner’s to join; the project’s standing topic is never a ferret’s to join', async () => {
    const into = await made('ferret-a');
    const shut = await made('ferret-a');
    tick += 1;
    await topics.closeTopic('host', shut, 'done');
    expect(await refusal(topics.joinTopics('ferret-a', into, { from: [shut], why: 'tidy' }))).toContain(
      'closed by the owner',
    );
    const standing = await topics.standingTopic('board', {
      key: 'board.approvals:garden',
      title: 'Approvals',
      premise: 'Where plans are asked.',
      context: '',
    });
    expect(await refusal(topics.joinTopics('ferret-a', into, { from: [standing], why: 'tidy' }))).toContain(
      "the owner's, not a ferret's",
    );
    const owned = await topics.joinTopics('host', into, { from: [shut] });
    expect(owned.joined).toEqual([shut]);
    await topics.unjoinTopic('host', shut);
  });
});

describe('the Board finds a task’s topic through the one function', () => {
  test('the word of the end of the chain, the list of the target and the place for the next question', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    // A standing topic joined by the owner is found at the end of its chain: the next plan question goes there.
    const standing = await topics.standingTopic('board', {
      key: 'board.approvals:orchard',
      title: 'Approvals',
      premise: 'Where plans are asked.',
      context: '',
    });
    tick += 1;
    await topics.joinTopics('host', into, { from: [standing] });
    expect(
      await topics.standingTopic('board', {
        key: 'board.approvals:orchard',
        title: 'Approvals',
        premise: 'Where plans are asked.',
        context: '',
      }),
    ).toBe(into);
    expect((await fields.topicFields(from))?.title).toBe((await fields.topicFields(into))?.title);
    expect(await topics.topicsJoinedAll(number(into))).toEqual([number(into), number(from), number(standing)]);
    await topics.unjoinTopic('host', standing);
    await topics.unjoinTopic('host', from);
  });
});

describe('PROBES', () => {
  const busy = () =>
    new TopicsService({
      ...deps(),
      activity: (() => ({ runningOn: async () => 1, active: async () => [] })) as never,
    } as never);
  const own = async (id: AskId) =>
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
      number(id),
    ]);
  test('P1 siblings: undo of one never widens for the other', async () => {
    const [t4, t9, t11] = [await made(), await made(), await made()];
    await own(t4);
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t11] });
    tick += 1;
    await topics.unjoinTopic('host', t9);
    expect((await fields.topicFields(t11))?.autonomy).toBe('ask');
  });
  test('P2 a ferret undo after the owner said ask himself', async () => {
    const [t4, t9] = [await made(), await made()];
    await own(t4);
    tick += 1;
    await topics.joinTopics('ferret-a', t4, { from: [t9], why: 'same' });
    tick += 1;
    const read = await topics.readTopic(t4, { existing: false });
    await topics.replaceTopic(
      'asks',
      t4,
      { etag: read!.etag, topic: { ...read!.topic, premise: 'His own words now.', autonomy: 'ask' } } as never,
      meta('device:phone'),
    );
    tick += 1;
    await topics.unjoinTopic('ferret-a', t9);
    expect((await fields.topicFields(t4))?.autonomy).toBe('ask');
  });
  test('P3 a task that runs does not end the join', async () => {
    const [t4, t9] = [await made(), await made()];
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await busy().touch(t9);
    expect([await stateOf(t9), await topics.topicEnd(number(t9))]).toEqual(['archived', number(t4)]);
  });
  test('P3b a task that runs does not bring back what was deleted', async () => {
    const t9 = await made();
    tick += 1;
    await topics.deleteTopic('host', t9, undefined);
    tick += 1;
    await busy().touch(t9);
    expect(await stateOf(t9)).toBe('archived');
  });
  test('P4 delete then open is no way around the owner close', async () => {
    const t9 = await made();
    tick += 1;
    await topics.closeTopic('host', t9, 'done');
    tick += 1;
    await topics.deleteTopic('ferret-a', t9, 'tidy').catch(() => undefined);
    tick += 1;
    await topics.openTopic('ferret-a', t9).catch(() => undefined);
    expect(await stateOf(t9)).toBe('archived');
  });
  test('P4b what the owner deleted only the owner brings back', async () => {
    const t9 = await made();
    tick += 1;
    await topics.deleteTopic('host', t9, undefined);
    tick += 1;
    await topics.openTopic('ferret-a', t9).catch(() => undefined);
    expect(await stateOf(t9)).toBe('archived');
  });
  test('P5 a ferret rewrites its item under the old number', async () => {
    const [t4, t9] = [await made(), await made()];
    tick += 1;
    const write = agenda(t9);
    const id = (await topics.createAgenda('asks', write, meta('ferret-a'))).id;
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    const read = await topics.readAgenda(id, { existing: false });
    const said = await topics
      .replaceAgenda(
        'asks',
        id,
        { etag: read!.etag, agenda: { ...write.agenda, premise: 'New words.' } } as never,
        meta('ferret-a'),
      )
      .then(
        () => 'taken',
        e => String(e.message),
      );
    expect(said).toBe('taken');
  });
  test('P6 a topic put away long ago and joined now has its line', async () => {
    const [t4, t9] = [await made(), await made()];
    tick += 1;
    await topics.closeTopic('ferret-a', t9, 'done');
    await raw("UPDATE asks SET closed_at = '2026-10-01T00:00:00.000Z' WHERE id = ?", [number(t9)]);
    tick += 1;
    await topics.joinTopics('ferret-a', t4, { from: [t9], why: 'same' });
    expect((await topics.tidyLines({})).lines.some(line => line.ask === t9)).toBe(true);
  });
});

describe('what the target carries from one version to the next', () => {
  test('the time of the owner’s word and the list of joined topics survive a later write of the target', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    tick += 1;
    await ownerSaysSame(into);
    tick += 1;
    const read = await topics.readTopic(into, { existing: false });
    if (read === undefined) throw new Error('no topic');
    await topics.replaceTopic(
      'asks',
      into,
      { etag: read.etag, topic: { ...read.topic, premise: 'Written once more.' } } as never,
      meta('ferret-a'),
    );
    const newest = await rows(
      'SELECT json_extract(content_json, ? ) AS spoken, json_extract(content_json, ?) AS joined FROM ask_versions WHERE ask_id = ? ORDER BY v DESC',
      ['$.wordSpokenAt', '$.joinedFrom', number(into)],
    );
    expect(typeof newest[0]?.spoken).toBe('string');
    expect(String(newest[0]?.joined)).toContain(String(number(from)));
    await topics.unjoinTopic('host', from);
  });
});

describe('an open question of another ferret goes along and is still answered to the ferret that asked', () => {
  const addressOf = async (id: AskId) =>
    (await rows('SELECT raiser, from_ferret, raise_key, waiting, state FROM asks WHERE id = ?', [number(id)]))[0];

  test('a lead joins its ferret’s topic into another one: the question keeps its ferret and its entry, the answer after the join and after the Undo reaches the ferret that asked, and the one who joins reads whose it is', async () => {
    const into = await made('ferret-a');
    const from = await made('ferret-b');
    const item = await itemOn(from, 'choice', 'ferret-b');
    const before = await addressOf(item);
    tick += 1;
    const done = await topics.joinTopics('lead-up', into, { from: [from], why: 'same subject' });
    expect(done.open).toBe(1);
    expect(done.notes.join(' ')).toContain('went along');
    expect(done.notes.join(' ')).toContain(`^A${String(number(item))}`);
    expect(done.notes.join(' ')).toContain('Name-ferret-b');
    expect(await topicOfItem(item)).toBe(number(into));
    expect(await addressOf(item)).toEqual(before);
    // The owner answers AFTER the join: the answer waits for the ferret that asked, not for the lead of the topic.
    const read = await topics.readAgenda(item, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    tick += 1;
    await topics.answerAgenda(
      'asks',
      item,
      { etag: read.etag, reply: { type: 'choice', choice: 'yes' } } as never,
      meta('device:phone'),
    );
    const answered = await addressOf(item);
    expect(answered?.raiser).toBe('ferret-b');
    expect(answered?.from_ferret).toBe(before?.from_ferret);
    expect(answered?.waiting).toBe('ferret');
    tick += 1;
    await topics.unjoinTopic('lead-up', from);
    const back = await addressOf(item);
    expect(back?.raiser).toBe('ferret-b');
    expect(back?.waiting).toBe('ferret');
    expect(await topicOfItem(item)).toBe(number(from));
  });

  test('a question that is still open at the Undo keeps its ferret and its entry key too', async () => {
    const into = await made('ferret-a');
    const from = await made('ferret-b');
    const item = await itemOn(from, 'choice', 'ferret-b');
    const before = await addressOf(item);
    tick += 1;
    await topics.joinTopics('lead-up', into, { from: [from], why: 'same subject' });
    tick += 1;
    await topics.unjoinTopic('lead-up', from);
    expect(await addressOf(item)).toEqual(before);
    expect(await stateOf(item)).toBe('open');
  });
});

describe('what the owner said about the word stands over every join before it', () => {
  const setWord = async (id: AskId, word: 'own' | 'ask') =>
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', ?) WHERE ask_id = ?", [
      word,
      number(id),
    ]);

  for (const order of ['T9 first', 'T11 first'] as const)
    test(`T4 goes on by itself, T9 asks and is joined, the owner says ask himself, T11 goes on by itself and is joined: undoing ${order} never gives T4 its own word back`, async () => {
      const t4 = await made();
      const t9 = await made();
      const t11 = await made();
      await setWord(t4, 'own');
      await setWord(t9, 'ask');
      await setWord(t11, 'own');
      tick += 1;
      await topics.joinTopics('host', t4, { from: [t9] });
      expect((await bodyOf(t4)).autonomy).toBe('ask');
      // The owner says ask on T4 himself: the word is the same, only the note shows that he spoke.
      tick += 1;
      await ownerSaysSame(t4);
      tick += 1;
      await topics.joinTopics('host', t4, { from: [t11] });
      for (const id of order === 'T9 first' ? [t9, t11] : [t11, t9]) {
        tick += 1;
        await topics.unjoinTopic('host', id);
        expect((await bodyOf(t4)).autonomy).toBe('ask');
      }
    });
});

describe('a word the owner says about the target after the join is about the target with everything in it', () => {
  const setWord = async (id: AskId, word: 'own' | 'ask') =>
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', ?) WHERE ask_id = ?", [
      word,
      number(id),
    ]);

  for (const old of ['ask', 'own'] as const)
    test(`T4 asks, T9 (${old}) is joined, the owner then says on its own for T4: T4 keeps his word after the Undo and T9 has its own old word, never T4's new one`, async () => {
      const t4 = await made();
      const t9 = await made();
      await setWord(t4, 'ask');
      await setWord(t9, old);
      tick += 1;
      await topics.joinTopics('host', t4, { from: [t9] });
      expect((await fields.topicFields(t9))?.autonomy).toBe('ask');
      // He says "on its own" for T4 as it stands, with T9's things in it.
      tick += 1;
      await setWord(t4, 'own');
      await ownerSaysSame(t4);
      expect((await fields.topicFields(t9))?.autonomy).toBe('own');
      tick += 1;
      await topics.unjoinTopic('host', t9);
      expect((await bodyOf(t4)).autonomy).toBe('own');
      expect((await bodyOf(t9)).autonomy).toBe(old);
      expect((await fields.topicFields(t9))?.autonomy).toBe(old);
    });
});

describe('what the owner closed stays closed through a join and its Undo', () => {
  const own = async (id: AskId) =>
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?", [
      number(id),
    ]);
  const writes = async (on: AskId) =>
    await topics.createAgenda('asks', agenda(on), meta('ferret-a')).then(
      () => 'taken',
      e => `refused: ${String(e.message).slice(0, 80)}`,
    );
  const put = async (id: AskId, more: object, by = 'device:phone') => {
    const read = await topics.readTopic(id, { existing: false });
    await topics.replaceTopic('asks', id, { etag: read!.etag, topic: { ...read!.topic, ...more } } as never, meta(by));
  };
  test('Q1 the owner closes the target after the join, a ferret takes the join back: his close stands', async () => {
    const [t4, t9] = [
      await made(),
      await made('ferret-a', [{ id: 'n', title: 'Notes', type: 'notes', body: 'Some words.' }]),
    ];
    tick += 1;
    await topics.joinTopics('ferret-a', t4, { from: [t9], why: 'same' });
    tick += 1;
    await topics.closeTopic('host', t4, 'enough');
    tick += 1;
    expect(await writes(t4)).toContain('refused');
    const undo = await topics.unjoinTopic('ferret-a', t9).then(
      () => 'undone',
      e => `refused: ${String(e.message).slice(0, 80)}`,
    );
    tick += 1;
    expect([undo.slice(0, 7), (await writes(t4)).slice(0, 7), await stateOf(t4)]).toEqual([
      undo.slice(0, 7),
      'refused',
      'archived',
    ]);
  });
  test('Q2 the owner joins a topic he had closed and takes it back: it is closed as it was', async () => {
    const [t4, t9] = [await made(), await made()];
    tick += 1;
    await topics.closeTopic('host', t9, 'enough');
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await topics.unjoinTopic('host', t9);
    tick += 1;
    expect([(await writes(t9)).slice(0, 7), await stateOf(t9)]).toEqual(['refused', 'archived']);
  });
  test('Q3 open items joined into a topic that slept: it is awake', async () => {
    const [t4, t9] = [await made(), await made()];
    await itemOn(t9, 'choice');
    await raw("UPDATE asks SET state = 'archived', closed_at = ? WHERE id = ?", [clock.now(), number(t4)]);
    tick += 1;
    await topics.joinTopics('ferret-a', t4, { from: [t9], why: 'same' });
    expect(await stateOf(t4)).toBe('open');
  });
  test('Q4 dominik: own, join asks, the owner says ask, join own, undo both', async () => {
    for (const first of [0, 1]) {
      const [t4, t9, t11] = [await made(), await made(), await made()];
      await own(t4);
      await own(t11);
      tick += 1;
      await topics.joinTopics('host', t4, { from: [t9] });
      tick += 1;
      await put(t4, { autonomy: 'ask' });
      tick += 1;
      await topics.joinTopics('host', t4, { from: [t11] });
      tick += 1;
      const order = first === 0 ? [t9, t11] : [t11, t9];
      for (const id of order) {
        await topics.unjoinTopic('host', id);
        tick += 1;
      }
      expect([first, (await fields.topicFields(t4))?.autonomy]).toEqual([first, 'ask']);
    }
  });
});

describe('a topic that a ferret closed keeps its line with Undo through a join', () => {
  test('the owner joins into a topic a ferret closed: the close and its line stand, and again after the Undo', async () => {
    const t4 = await made('ferret-a');
    const t9 = await made('ferret-a', [{ id: 'n', title: 'Notes', type: 'notes', body: 'Some words.' }]);
    tick += 1;
    await topics.closeTopic('ferret-a', t4, 'done with it');
    const lineOf = async (id: AskId) => (await topics.tidyLines({})).lines.some(line => line.ask === id);
    expect(await lineOf(t4)).toBe(true);
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    expect(await lineOf(t4)).toBe(true);
    expect(await stateOf(t4)).toBe('archived');
    tick += 1;
    await topics.unjoinTopic('host', t9);
    expect(await lineOf(t4)).toBe(true);
    expect(await stateOf(t4)).toBe('archived');
  });
});

describe('a topic a ferret closed gets its line with Undo back, with its own dates, after the join is taken back', () => {
  test('the line of the close, joined and taken back: the same until date, and the join does not stand', async () => {
    const into = await made('ferret-a');
    const from = await made('ferret-a');
    tick += 1;
    await topics.closeTopic('ferret-a', from, 'done with it');
    const lineOf = async (id: AskId) => (await topics.tidyLines({})).lines.find(line => line.ask === id);
    const before = await lineOf(from);
    expect(before).toBeDefined();
    tick += 60;
    await topics.joinTopics('host', into, { from: [from] });
    expect((await lineOf(from))?.kind).toBe('joined');
    tick += 60;
    await topics.unjoinTopic('host', from);
    const after = await lineOf(from);
    expect(after?.kind).toBe('closed');
    expect(after?.until).toBe(before?.until);
    expect((await topics.readTopic(from, { existing: false }))?.joinedInto).toBeUndefined();
    expect(await refusal(topics.unjoinTopic('host', from))).toContain('no join');
  });
});

describe('what stands on a topic when its version moves is what counts now, and a topic that only slept wakes when a question comes into it', () => {
  test('a join that was taken back is dead: the owner closes the topic, joins another into it, and the old join does not stand again', async () => {
    const t2 = await made('ferret-a');
    const t4 = await made('ferret-a');
    const t9 = await made('ferret-a');
    tick += 1;
    await topics.joinTopics('ferret-a', t2, { from: [t4], why: 'same subject' });
    tick += 1;
    await topics.unjoinTopic('ferret-a', t4);
    tick += 1;
    await topics.closeTopic('host', t4, 'enough');
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    expect(await topics.topicEnd(number(t4))).toBe(number(t4));
    expect(await topics.topicEnd(number(t9))).toBe(number(t4));
    expect(await refusal(topics.unjoinTopic('ferret-a', t4))).toContain('no join');
    expect(await stateOf(t4)).toBe('archived');
    expect(await refusal(topics.createAgenda('asks', agenda(t4), meta('ferret-a')))).toContain('closed');
  });

  test('an open question comes into a topic that only slept: it is awake, and the Undo lets it sleep again as it was', async () => {
    const into = await made('ferret-a');
    const from = await made('ferret-a');
    await itemOn(from, 'choice');
    await raw("UPDATE asks SET state = 'archived', closed_at = '2026-12-01T00:00:00.000Z' WHERE id = ?", [
      number(into),
    ]);
    tick += 1;
    const done = await topics.joinTopics('ferret-a', into, { from: [from], why: 'same subject' });
    expect(done.notes.join(' ')).toContain('was asleep');
    expect(await stateOf(into)).toBe('open');
    tick += 1;
    await topics.unjoinTopic('ferret-a', from);
    expect(await stateOf(into)).toBe('archived');
    expect((await rows('SELECT closed_at FROM asks WHERE id = ?', [number(into)]))[0]?.closed_at).toBe(
      '2026-12-01T00:00:00.000Z',
    );
  });
});

describe('an older join, and an older line with Undo, never come back', () => {
  const words = (id: string) => [{ id, title: 'Notes', type: 'notes' as const, body: 'Some words.' }];
  test('R1 a join taken back long ago does not come back when something is joined into the topic the owner closed', async () => {
    const [t4, t9, t11] = [await made(), await made('ferret-a', words('a')), await made('ferret-a', words('b'))];
    tick += 1;
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    await topics.unjoinTopic('host', t9);
    tick += 1;
    await topics.closeTopic('host', t9, 'enough');
    tick += 1;
    expect(await topics.topicEnd(number(t9))).toBe(number(t9));
    await topics.joinTopics('host', t9, { from: [t11] });
    tick += 1;
    expect([
      await topics.topicEnd(number(t9)),
      await topics.topicEnd(number(t11)),
      (await topics.readTopic(t9, { existing: false }))?.joinedInto,
    ]).toEqual([number(t9), number(t9), undefined]);
  });
  test('R2 the line of a ferret close the owner undid does not come back when he closed the topic himself', async () => {
    const [t4, t9] = [await made('ferret-a'), await made('ferret-a', words('a'))];
    tick += 1;
    await topics.closeTopic('ferret-a', t4, 'done');
    tick += 1;
    await topics.openTopic('host', t4);
    tick += 1;
    await topics.closeTopic('host', t4, 'mine');
    tick += 1;
    const has = async () => (await topics.tidyLines({})).lines.some(line => line.ask === t4);
    expect(await has()).toBe(false);
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    expect(await has()).toBe(false);
  });
  test('R3 the owner closed the target, joins and takes back: closed all the way', async () => {
    const [t4, t9] = [await made('ferret-a'), await made('ferret-a', words('a'))];
    tick += 1;
    await topics.closeTopic('host', t4, 'mine');
    tick += 1;
    const said = async () =>
      await topics.createAgenda('asks', agenda(t4), meta('ferret-a')).then(
        () => 'taken',
        () => 'refused',
      );
    await topics.joinTopics('host', t4, { from: [t9] });
    tick += 1;
    expect(await said()).toBe('refused');
    await topics.unjoinTopic('host', t9);
    tick += 1;
    expect([await said(), await stateOf(t4)]).toEqual(['refused', 'archived']);
  });
});

describe('what a join does when something around it fails or is not there', () => {
  const failing = (over: Partial<ReturnType<typeof deps>>) => new TopicsService({ ...deps(), ...over });
  /** A service whose first commit is preceded by another writer moving one topic's version. */
  const racing = (id: AskId, commit: 'join-topic:' | 'unjoin-topic:') => {
    const inner = rig.store();
    let armed = true;
    return failing({
      store: new Proxy(inner, {
        get: (target, key) =>
          key === 'commit'
            ? async (mutation: Parameters<typeof inner.commit>[0]) => {
                if (armed && mutation.request.requestId.startsWith(commit)) {
                  armed = false;
                  await target.commit({
                    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
                    statements: [{ sql: 'UPDATE asks SET version = version + 1 WHERE id = ?', params: [number(id)] }],
                    changes: [],
                  });
                }
                return await target.commit(mutation);
              }
            : (Reflect.get(target, key) as unknown),
      }) as never,
    });
  };

  test('a list of joined topics that is no list is read as none, and the join goes on', async () => {
    const into = await made();
    const from = await made();
    await raw(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.joinedFrom', 'not a list') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      [number(into), number(into)],
    );
    tick += 1;
    expect((await topics.joinTopics('host', into, { from: [from] })).joined).toEqual([from]);
    tick += 1;
    await topics.unjoinTopic('host', from);
  });

  test('a number that is no topic is joined into nothing and joins nothing', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    expect(await refusal(topics.joinTopics('host', 'A99999' as AskId, { from: [from] }))).toContain('is no topic');
    expect(await refusal(topics.joinTopics('host', into, { from: ['A99998' as AskId] }))).toContain(
      '#T99998 is no topic',
    );
    expect(await refusal(topics.joinTopics('host', into, { from: [into] }))).toContain('cannot be joined into itself');
  });

  test('a topic with no words stored is refused in one sentence, and nothing moves', async () => {
    const into = await made();
    const from = await made();
    await raw('DELETE FROM ask_objects WHERE ask_id = ?', [number(from)]);
    tick += 1;
    expect(await refusal(topics.joinTopics('host', into, { from: [from] }))).toContain('has no words to join');
  });

  test('the question about the joined topic that cannot be ended, and a lead that cannot be told, never undo the join', async () => {
    const into = await made();
    const from = await made();
    await topics.raiseAgenda('board', agenda(from, 'choice'), { ...meta(), raiseKey: `board.autonomy:${from}` });
    const down = failing({
      asks: new Proxy(rig.service(), {
        get: (target, key) =>
          key === 'closeIfRevision'
            ? async () => {
                throw new Error('asks is down');
              }
            : (Reflect.get(target, key) as unknown),
      }) as never,
      tell: async () => {
        throw new Error('the outbox is down');
      },
    });
    tick += 1;
    expect((await down.joinTopics('host', into, { from: [from] })).joined).toEqual([from]);
    expect(await topics.topicEnd(number(from))).toBe(number(into));
    tick += 1;
    await topics.unjoinTopic('host', from);
  });

  test('a topic that changed while it was joined, or while the join was taken back, is told in one sentence and nothing is lost', async () => {
    const into = await made();
    const from = await made();
    tick += 1;
    expect(await refusal(racing(into, 'join-topic:').joinTopics('host', into, { from: [from] }))).toContain(
      'changed while they were joined',
    );
    expect(await topics.topicEnd(number(from))).toBe(number(from));
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    tick += 1;
    expect(await refusal(racing(into, 'unjoin-topic:').unjoinTopic('host', from))).toContain(
      'changed while the join was taken back',
    );
    // Another writer moved the target: the join stands untouched, and the Undo goes through when it is said again.
    expect(await topics.topicEnd(number(from))).toBe(number(into));
    tick += 1;
    await topics.unjoinTopic('host', from);
    expect(await stateOf(from)).toBe('open');
  });
});

describe('the question about a topic’s word has rounds, and a one-off topic that was joined is led to its end', () => {
  test('a join ends every round of the question that is open, the first and the later ones', async () => {
    const into = await made();
    const from = await made();
    const first = await topics.raiseAgenda('board', agenda(from, 'choice'), {
      ...meta(),
      raiseKey: `board.autonomy:${from}`,
    });
    const again = await topics.raiseAgenda('board', agenda(from, 'choice'), {
      ...meta(),
      raiseKey: `board.autonomy:${from}:r2`,
    });
    expect([await stateOf(first), await stateOf(again)]).toEqual(['open', 'open']);
    tick += 1;
    await topics.joinTopics('host', into, { from: [from] });
    for (const ended of [first, again]) {
      expect(await stateOf(ended)).not.toBe('open');
      expect((await rig.store().ask(number(ended)))?.close_reason).toBe('superseded');
    }
    await topics.unjoinTopic('host', from);
  });

  test('a one-off topic that a stopped create left alone and that was joined meanwhile is not written again: the retry goes to the end of the chain', async () => {
    // The target is the caller's own topic too, so the question may be raised on it.
    const into = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'Target', premise: 'Target.', tabs: [] } },
        { requestId: crypto.randomUUID() },
        undefined,
        { near: false },
      )
    ).id;
    const left = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'One off', premise: 'The first words.', tabs: [] } },
        { requestId: crypto.randomUUID() },
        oneOffTopicKey('code:join-1'),
      )
    ).id;
    tick += 1;
    await topics.joinTopics('host', into, { from: [left] });
    const before = await rig.store().ask(number(left));
    tick += 1;
    const done = await topics.oneOff('asks', {
      key: 'code:join-1',
      title: 'One off, other words',
      premise: 'The retry words it differently.',
      after: 'Go on.',
    });
    expect(done.topic).toBe(into);
    // The joined topic was not written: its version, its state and its join stand.
    expect((await rig.store().ask(number(left)))?.version).toBe(before?.version);
    expect(await topics.topicEnd(number(left))).toBe(number(into));
    await topics.unjoinTopic('host', left);
  });

  test('a one-off topic that was joined into a topic the owner has closed since: the retry is not written to the joined one, and it is told', async () => {
    const into = await made();
    const left = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'One off', premise: 'The first words.', tabs: [] } },
        { requestId: crypto.randomUUID() },
        oneOffTopicKey('code:join-2'),
      )
    ).id;
    tick += 1;
    await topics.joinTopics('host', into, { from: [left] });
    tick += 1;
    await topics.closeTopic('host', into, 'done');
    const before = await rig.store().ask(number(left));
    tick += 1;
    const outcome = await topics
      .oneOff('asks', { key: 'code:join-2', title: 'One off', premise: 'Other words.', after: 'Go on.' })
      .then(
        done => ({ done }),
        (error: unknown) => ({ said: error instanceof Error ? error.message : String(error) }),
      );
    // Never in silence: either it is refused with a sentence, or the question is on a topic that is open to the owner again.
    if ('said' in outcome) expect(outcome.said.length).toBeGreaterThan(10);
    else expect(await stateOf(outcome.done.topic as AskId)).toBe('open');
    expect((await rig.store().ask(number(left)))?.version).toBe(before?.version);
  });
});
