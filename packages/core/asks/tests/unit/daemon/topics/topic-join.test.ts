/**
 * JOINING TOPICS and taking the join back, on a real `asks.sqlite`. The proof that decides: nothing the owner wrote is missing after a join
 * and after its Undo (the rows of items, answers, words, Requests and tabs, compared whole before, after and after Undo).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AgendaCreate, AskId } from '../../../../contract/v2/index.ts';
import { TopicFieldsService } from '../../../../daemon/lib/topics/fields.ts';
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
  now: () =>
    `2026-12-27T09:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}.000Z`,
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
  await rig.store().rows<Record<string, unknown>>({ sql, params: [...params] });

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
    title: `Question ${signs()}`,
    topic: on,
    premise: `Why now: ${signs()}`,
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
  objects: await rows('SELECT ask_id, body_json, answering FROM ask_objects ORDER BY ask_id'),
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

  test('Kirin’s answer in the same moment as the join lands once, on its own item, whichever came first', async () => {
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
    expect(back.notes.join(' ')).not.toContain('keeps the word');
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
      "UPDATE ask_objects SET body_json = json_set(body_json, '$.tabs[2].body', 'Edited by hand.') WHERE ask_id = ?",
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

  test('words too big for one topic: one tab says where they are, no word is cut, and the joined topic is whole', async () => {
    const into = await made('ferret-a', [{ id: 'big', title: 'Big', type: 'notes', body: 'y'.repeat(190_000) }]);
    const from = await made('ferret-a', [
      { id: 'one', title: 'One', type: 'notes', body: 'z'.repeat(150_000) },
      { id: 'two', title: 'Two', type: 'notes', body: 'w'.repeat(150_000) },
    ]);
    const before = await bodyOf(from);
    tick += 1;
    const result = await topics.joinTopics('host', into, { from: [from] });
    expect(result.tabs).toBe(1);
    expect(result.notes.join(' ')).toContain('did not fit as tabs');
    const tabs = (await bodyOf(into)).tabs ?? [];
    expect(tabs.map(tab => tab.id)).toEqual(['big', `from-t${String(number(from))}`]);
    expect(tabs[1]?.body).toContain(`#T${String(number(from))}`);
    expect(await bodyOf(from)).toEqual(before);
    await topics.unjoinTopic('host', from);
    expect((await bodyOf(into)).tabs?.map(tab => tab.id)).toEqual(['big']);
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
    expect((await topics.readAgenda(item, { existing: false }))?.agenda.title).toContain('Question');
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
    const done = await topics.joinTopics('ferret-a', into, { from: [from], why: 'same subject' });
    expect(done.joined).toEqual([from]);
    expect(told).toEqual([]);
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
      'standing topic',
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
