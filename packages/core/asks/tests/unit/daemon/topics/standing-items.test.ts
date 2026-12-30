/**
 * A LEAD'S OWN QUESTION THAT STANDS WITH ANOTHER LEAD'S (`fy agenda merge A9 --into A7 --same`), on a real `asks.sqlite`, made-up names. The proof that
 * decides: the owner is asked once, whatever they say there reaches both ferrets once, no yes is carried, and a question nobody answered is open again.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { type AskId, AskFerretStoppedError, type ItemDocument } from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { hasRoomForOneMore, mayStand } from '../../../../daemon/lib/topics/joining-items.ts';
import { MAX_STANDING, standingOn } from '../../../../daemon/lib/topics/standing-items.ts';
import { planStandingDue, settleStanding } from '../../../../daemon/lib/topics/standing-pass.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/** The ledger's name for a question that hangs on an item (`hung/statements.ts`). */
const HOLDS = '#holds';
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 30, 9, 0, 0);
interface Facts {
  readonly project?: string;
  readonly parent?: string;
  readonly stoppedAt?: string;
}
let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
let facts: Record<string, Facts> = {};
const clock = { now: () => new Date(START + tick * 1000).toISOString() };
let namesFail = false;
const name = (ferret: string): Promise<string> => {
  if (namesFail) throw new Error('the names cannot be read');
  return Promise.resolve(`Name-${ferret}`);
};
const service = (store = rig.store()) =>
  new TopicsService({
    store,
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => facts[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => facts[ferret]?.parent === lead,
    nameOf: name,
    ferretFacts: async ferret => (facts[ferret] === undefined ? undefined : { ended: false, ...facts[ferret] }),
    projectOf: async ferret => facts[ferret]?.project,
    tell: async () => undefined,
    mask: async texts => texts.map(text => text.replaceAll('hunter2-secret', '[secret]')),
  });
beforeAll(async () => {
  rig = await asksRig({ nameOf: name, now: () => clock.now() });
  topics = service();
});
beforeEach(() => {
  facts = Object.fromEntries(['mara', 'theo', 'ivo', 'nell', 'odo'].map(each => [each, { project: 'garden' }]));
});
afterAll(async () => await rig.dispose());
afterEach(async () => {
  await write("UPDATE asks SET state = 'dismissed' WHERE kind = 'agenda' AND state = 'open'");
  await write('UPDATE ask_objects SET verify_pending = NULL');
});

const num = (id: string): number => Number(id.slice(1));
const meta = (by = 'device:phone') => ({ requestId: crypto.randomUUID(), by });
const signs = () => `n${crypto.randomUUID().slice(0, 8)}`;
const rows = async (sql: string, params: readonly unknown[] = []) =>
  await rig.store().rows<Record<string, unknown>>({ sql: `${sql} LIMIT 100000`, params: [...params] });
/** A shape the program's own acts do not write, or what an older build would have left. */
async function write(sql: string, ...params: readonly (string | number | null)[]): Promise<void> {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params }],
    changes: [],
  });
  expect(done).toMatchObject({ ok: true });
}
const stateOf = async (id: string) => String((await rows('SELECT state FROM asks WHERE id = ?', [num(id)]))[0]?.state);
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const read = async (id: string) => {
  const found = await topics.readAgenda(id as AskId, { existing: false });
  if (found === undefined) throw new Error('no item');
  return found;
};
type Shape = Partial<Omit<ItemDocument, 'topic'>>;
const document = (topic: AskId, shape: Shape = {}): ItemDocument =>
  ({
    topic,
    title: `Item ${signs()} ${signs()}`,
    type: 'choice',
    overview: [{ label: 'Context', text: `Why: ${signs()}` }],
    now: 'Two ways stand open.\n\nPick the one you want.',
    tabs: 'not-needed',
    options: [{ label: 'North' }, { label: 'South', detail: 'It is slower.' }],
    recommended: 'North',
    why: 'It is nearer.',
    after: 'Then it goes on.',
    links: { tasks: ['F12'], artifacts: [] },
    ...shape,
  }) as ItemDocument;
/** An item that only tells and waits for a Got it. */
const TELLS = {
  type: 'got-it',
  now: 'The report is ready.',
  options: undefined,
  recommended: undefined,
  why: undefined,
} as Shape;
const topicBy = new Map<string, AskId>();
const topicOf = async (by: string): Promise<AskId> => {
  const known = topicBy.get(by);
  if (known !== undefined) return known;
  const topic = { title: `Subject ${signs()} ${signs()}`, premise: `About ${signs()}`, tabs: [] };
  const { id } = await topics.createTopic('asks', { topic }, meta(by), undefined, { near: false });
  topicBy.set(by, id);
  return id;
};
const item = async (by: string, shape: Shape = {}): Promise<AskId> => {
  tick += 1;
  const doc = document(await topicOf(by), shape);
  return (await topics.createItem('asks', { item: doc }, meta(by), { near: false })).id;
};
const answer = async (id: string, reply: unknown = { type: 'choice', choice: 'south', text: 'only this week' }) => {
  tick += 1;
  const { etag } = await read(id);
  return await topics.answerAgenda('asks', id as AskId, { etag, reply } as never, meta());
};
const join = async (by: string, mine: string, into: string, same = true) => {
  tick += 1;
  return await topics.joinItems(by, into as AskId, {
    from: [mine as AskId],
    why: 'the same question',
    ...(same ? { same: true } : {}),
  });
};
const undo = async (by: string, id: string) => {
  tick += 1;
  return await topics.unjoinItem(by, id as AskId);
};
const close = async (id: string, by: string, reason: 'withdrawn' | 'dismissed') => {
  tick += 1;
  await rig.service().close('asks', id as AskId, { reason }, meta(by));
};
const pass = async (): Promise<number> => {
  tick += 1;
  return await topics.standingPass(message => {
    throw new Error(message);
  });
};
interface Sent {
  readonly id: string;
  readonly ferret: string;
  readonly text: string;
  readonly hold?: true;
  readonly from?: string;
  readonly at?: string;
  readonly wake?: string;
}
const sentTo = async (ferret: string, words: string): Promise<readonly Sent[]> =>
  (await rows("SELECT effect_id, payload FROM outbox WHERE kind = 'deliver' ORDER BY rowid"))
    .map(each => ({ id: String(each.effect_id), ...(JSON.parse(String(each.payload)) as Omit<Sent, 'id'>) }))
    .filter(each => each.ferret === ferret && each.text.includes(words));
const standsAt = async (id: string) => (await standingOn(rig.store(), num(id))).map(each => each.id);
/** Mara's question that stands with Theo's. */
const pair = async (mineShape: Shape = {}, theirShape: Shape = {}) => {
  const theirs = await item('theo', theirShape);
  const mine = await item('mara', mineShape);
  expect(await join('mara', mine, theirs)).toMatchObject({ joined: [mine], open: [], tabs: 1 });
  return { mine, theirs };
};
/** What is told to Mara about the item of Theo. */
const heard = async (theirs: string) =>
  (await sentTo('mara', `^${theirs}`)).filter(each => each.id.startsWith('stands:'));

describe('the owner is asked once, and both hear the answer', () => {
  test('mine closes, its words stand in a tab, theirs keeps its title, question and buttons; a choice is told to both in one commit', async () => {
    const theirs = await item('theo');
    const mine = await item('mara', { title: 'Which way for the hedge' });
    const before = await read(theirs);
    const done = await join('mara', mine, theirs);
    expect(done).toMatchObject({ joined: [mine], open: [], already: [], tabs: 1 });
    expect(done.notes.join(' ')).toContain('the owner is asked once, and what they answer there comes to you too');
    expect(await stateOf(mine)).toBe('archived');
    const after = await read(theirs);
    expect(after.agenda.title).toBe(before.agenda.title);
    expect(after.agenda.rounds).toEqual(before.agenda.rounds);
    expect(after.etag).not.toBe(before.etag);
    expect(JSON.stringify(after.page?.tabs)).toContain('Which way for the hedge');
    expect(await heard(theirs)).toEqual([]);

    await answer(theirs);
    const [own] = (await sentTo('theo', `^${theirs}`)).filter(each => each.id.startsWith('deliver:'));
    const told = await heard(theirs);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ hold: true, wake: expect.any(String), from: 'theo', at: expect.any(String) });
    expect(told[0]?.text).toContain(
      `The owner answered ^${theirs} of Name-theo, and your question ^${mine} stood with it`,
    );
    expect(told[0]?.text).toContain('no yes for a task, a plan or a topic of yours');
    expect(told[0]?.text).toContain(own?.text as string);
    expect(told[0]?.text).toContain('only this week');
    expect(told[0]?.text).toContain(before.agenda.title);
    // Told and no more: nothing of the owner stands on mine, so no task, plan or topic of its ferret reads a yes there.
    expect(await rows('SELECT seq FROM ask_acts WHERE ask_id = ?', [num(mine)])).toEqual([]);
    expect(await rows('SELECT seq FROM ask_messages WHERE ask_id = ?', [num(mine)])).toEqual([]);
    // Answered: it stands no more, and no pass says it again or opens it.
    expect(await standsAt(theirs)).toEqual([]);
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    expect(await heard(theirs)).toHaveLength(1);
  });

  const form: Shape = {
    type: 'form',
    options: undefined,
    recommended: undefined,
    why: undefined,
    fields: [{ id: 'when', label: 'When', type: 'text' }],
  } as never;
  const todo: Shape = {
    type: 'todo',
    options: undefined,
    recommended: undefined,
    why: undefined,
    steps: [{ id: 'dig', text: 'Dig the bed.' }],
  } as never;
  // What mine wants stands on theirs too, else the two do not stand together (`asked-parts.ts`).
  for (const [road, shape, reply, words] of [
    ['a form', form, { type: 'form', values: { when: 'on Friday' } }, 'on Friday'],
    ['own words on a choice', {}, { type: 'words', text: 'neither of them, wait' }, 'neither of them, wait'],
    ['a to-do', todo, { type: 'got-it' }, 'Dig the bed.'],
  ] as const)
    test(`${road} reaches both, once`, async () => {
      const { theirs } = await pair(shape, shape);
      await answer(theirs, reply);
      const told = await heard(theirs);
      expect(told.map(each => each.text.includes(words))).toEqual([true]);
      await pass();
      expect(await heard(theirs)).toHaveLength(1);
    });

  test('a Later tells nobody and it goes on standing, the answer after it is told once, a second round is not', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs, { type: 'later' });
    expect(await heard(theirs)).toEqual([]);
    expect(await standsAt(theirs)).toEqual([num(mine)]);
    expect(await pass()).toBe(0);
    await answer(theirs);
    expect(await heard(theirs)).toHaveLength(1);
    tick += 1;
    const { etag } = await read(theirs);
    const again = document(await topicOf('theo'), {
      title: 'Which seeds go there',
      now: `The hedge goes south. ${signs()}\n\nPick the seeds.`,
      options: [{ label: 'Beans' }, { label: 'Peas' }],
      recommended: 'Beans',
    } as never);
    await topics.replaceItem('asks', theirs, { etag, item: again } as never, meta('theo'));
    await answer(theirs, { type: 'choice', choice: 'beans' });
    await pass();
    expect(await heard(theirs)).toHaveLength(1);
    expect(await stateOf(mine)).toBe('archived');
  });

  test('what they ask back is told and it goes on standing, by the pass too; closed after it without an answer, mine is open again', async () => {
    const { mine, theirs } = await pair();
    tick += 1;
    const { etag } = await read(theirs);
    const asked = { effect: 'needs-info', text: 'which hedge?' } as const;
    await rig.service().answerAgenda('asks', theirs, asked, etag, meta(), () => undefined);
    const told = await heard(theirs);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('asked something back');
    expect(told[0]?.text).toContain('which hedge?');
    expect(await standsAt(theirs)).toEqual([num(mine)]);
    // An older build took it: the number did not move.
    await write("DELETE FROM outbox WHERE effect_id LIKE 'stands:%'");
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands.heard', 0) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    await pass();
    await pass();
    expect(await heard(theirs)).toHaveLength(1);
    expect(await standsAt(theirs)).toEqual([num(mine)]);
    await close(theirs, 'theo', 'withdrawn');
    await pass();
    expect(await stateOf(mine)).toBe('open');
  });

  test('two that only tell: one Got it, both hear it once; theirs turned into a question since: mine still stands with it', async () => {
    // What only tells may be about a price: its Got it does nothing.
    const { mine, theirs } = await pair(
      { ...TELLS, title: 'Pay of the driver' },
      { ...TELLS, title: 'What the driver costs' },
    );
    expect(await pass()).toBe(0);
    await answer(theirs, { type: 'got-it' });
    const told = await heard(theirs);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain(`your item ^${mine} stood with it`);
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    const next = await pair(TELLS, TELLS);
    const { etag } = await read(next.theirs);
    tick += 1;
    const asks = document(await topicOf('theo'), { title: 'Which report goes out' });
    await topics.replaceItem('asks', next.theirs, { etag, item: asks } as never, meta('theo'));
    expect(await pass()).toBe(0);
    // And back, and a question once more: it stands there all the time and hears one answer.
    for (const shape of [TELLS, {}] as readonly Shape[]) {
      tick += 1;
      const written = document(await topicOf('theo'), { title: 'Which report goes out', ...shape });
      const now = (await read(next.theirs)).etag;
      await topics.replaceItem('asks', next.theirs, { etag: now, item: written } as never, meta('theo'));
      for (let look = 0; look < 10; look += 1) expect(await pass()).toBe(0);
    }
    await answer(next.theirs);
    expect(await heard(next.theirs)).toHaveLength(1);
    expect(await pass()).toBe(0);
    expect(await stateOf(next.mine)).toBe('archived');
  });

  test('why mine was raised as a new one is not read on theirs; every other line of its ferret is, and mine keeps them all', async () => {
    const [theirs, other] = [await item('theo'), await item('mara')];
    const raise = async () => {
      tick += 1;
      const input = { item: document(await topicOf('mara')), newItem: { reason: 'the same as the one of Theo' } };
      const { id } = await topics.createItem('asks', input, meta('mara'), { near: true });
      tick += 1;
      await write(
        "INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, 900, 'mara', 'Why this is a new item: said later', ?)",
        num(id),
        clock.now(),
      );
      return id;
    };
    const lines = async (id: string) =>
      (await rows('SELECT text FROM ask_messages WHERE ask_id = ? ORDER BY seq', [num(id)])).map(each =>
        String(each.text),
      );
    const tabOf = async (id: string) => JSON.stringify((await read(id)).page?.tabs);
    const mine = await raise();
    expect((await lines(mine))[0]).toBe('Why this is a new item: the same as the one of Theo');
    expect(await join('mara', mine, theirs)).toMatchObject({ joined: [mine], tabs: 1 });
    expect(await tabOf(theirs)).not.toContain('Why this is a new item: the same');
    expect(await tabOf(theirs)).toContain('Why this is a new item: said later');
    expect(await lines(mine)).toHaveLength(2);
    // Joined for another reason than that it asks the same: the line is part of what was said.
    const answered = await raise();
    await answer(answered);
    expect(await join('mara', answered, other, false)).toMatchObject({ joined: [answered] });
    expect(await tabOf(other)).toContain('Why this is a new item: the same');
  });

  test('it still counts as a question of its ferret and of its task, until it is answered there', async () => {
    const task = 'F90001';
    const { mine, theirs } = await pair({ links: { tasks: [task], artifacts: [] } });
    const asked = async () =>
      (await rig.service().openTaskLinks(undefined, 200)).rows
        .filter(row => row.task === task)
        .map(row => [row.id, row.waiting, row.told]);
    const [{ from_ferret: ferret } = {}] = await rows('SELECT from_ferret FROM asks WHERE id = ?', [num(mine)]);
    const stands = async () => (await rig.service().standingItems(String(ferret))).includes(mine as AskId);
    expect(await stateOf(mine)).toBe('archived');
    expect(await asked()).toEqual([[num(mine), 'owner', false]]);
    expect(await stands()).toBe(true);
    const page = async () => (await topics.ownStanding(String(ferret))).filter(each => each.id === mine);
    expect(await page()).toMatchObject([{ with: theirs, of: expect.any(String) }]);
    // What the Board judges a ferret's own items by: the list still gives it as its ferret's, and a read gives its own words, question and tasks.
    const listed = await rig
      .service()
      .find('board', { in: `ferret:${String(ferret)}`, state: ['open', 'archived'], limit: 100 });
    expect(listed.rows.find(row => row.id === mine)).toMatchObject({ state: 'archived', raiser: ferret });
    const own = await topics.readAgenda(mine as AskId, { existing: false });
    expect(own?.agenda.links.tasks).toEqual([task]);
    expect(own?.agenda.rounds.at(-1)?.action.type).toBe('choice');
    // Where it waits is where the other one waits.
    await write("UPDATE asks SET waiting = 'ferret' WHERE id = ?", num(theirs));
    expect(await asked()).toEqual([[num(mine), 'ferret', false]]);
    await write(
      "UPDATE asks SET waiting = 'owner', snoozed_until = '2999-01-01T00:00:00.000Z' WHERE id = ?",
      num(theirs),
    );
    expect(await asked()).toEqual([[num(mine), 'snoozed', false]]);
    expect(await stands()).toBe(true);
    await write('UPDATE asks SET snoozed_until = NULL WHERE id = ?', num(theirs));
    // A fact of the Board is for the item its ferret is read on, never for another ferret's.
    const fact = { line: 'Not committed.', choice: [] } as never;
    expect(await topics.addFact(mine as AskId, fact, meta(String(ferret)))).toBe(false);
    // Theirs goes further into a third: mine waits for the answer there.
    const third = await item('ivo');
    await join('theo', theirs, third);
    expect(await asked()).toEqual([[num(mine), 'owner', false]]);
    expect(await stands()).toBe(true);
    expect(await page()).toMatchObject([{ with: third }]);
    await answer(third);
    expect(await page()).toEqual([]);
    expect(await asked()).toEqual([]);
    expect(await stands()).toBe(false);
  });

  test('its ferret was cleared by the owner: the answer there is told to the other alone and starts nobody, nothing opens again, the tab stays', async () => {
    for (const end of ['answered', 'withdrawn'] as const) {
      const { mine, theirs } = await pair();
      const tabs = (await read(theirs)).page?.tabs ?? [];
      expect(await topics.endStanding(mine as AskId)).toBe(true);
      expect(await topics.endStanding(mine as AskId)).toBe(false);
      expect(await rig.service().standingItems('mara')).not.toContain(mine as AskId);
      expect((await read(theirs)).page?.tabs).toEqual(tabs);
      expect(await topics.joinedItemSentence(mine as AskId)).toContain('and that is over');
      if (end === 'answered') await answer(theirs);
      else await close(theirs, 'theo', 'withdrawn');
      await topics.standingPass();
      expect(await heard(theirs)).toEqual([]);
      expect(await sentTo('mara', `^${mine}`)).toEqual([]);
      expect(await stateOf(mine)).toBe('archived');
    }
  });

  test('taken back, it counts by itself again and no longer as one that stands', async () => {
    const { mine } = await pair();
    const [{ from_ferret: ferret } = {}] = await rows('SELECT from_ferret FROM asks WHERE id = ?', [num(mine)]);
    await undo('mara', mine);
    expect(await stateOf(mine)).toBe('open');
    expect(await rig.service().standingItems(String(ferret))).not.toContain(mine as AskId);
  });

  test('mine opens again while theirs is still open: its tab goes off theirs, and the words of theirs stay', async () => {
    const { mine, theirs } = await pair();
    const { etag, page } = await read(theirs);
    expect(page?.tabs).toHaveLength(1);
    tick += 1;
    const own = [{ id: 'more', title: 'More', body: 'What the shop said.' }];
    const tells = document(await topicOf('theo'), { ...TELLS, title: 'Which report goes out', tabs: own });
    await topics.replaceItem('asks', theirs, { etag, item: tells } as never, meta('theo'));
    expect((await read(theirs)).page?.tabs).toHaveLength(2);
    await write("UPDATE ask_objects SET answering = 'a' WHERE ask_id = ?", num(theirs));
    await pass();
    expect(await stateOf(mine)).toBe('archived');
    await write('UPDATE ask_objects SET answering = NULL WHERE ask_id = ?', num(theirs));
    await pass();
    expect([await stateOf(mine), await stateOf(theirs)]).toEqual(['open', 'open']);
    const after = await read(theirs);
    expect(after.page?.tabs).toEqual([expect.objectContaining({ title: 'More', body: 'What the shop said.' })]);
    expect(after.agenda.title).toBe('Which report goes out');
    await answer(theirs, { type: 'got-it' });
    expect(await heard(theirs)).toEqual([]);
  });

  test('a line added to that answer is told too; words on the old number reach both whole', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    tick += 1;
    await rig.service().addWords('asks', theirs, 'mind the roots', meta());
    const told = await heard(theirs);
    expect(told).toHaveLength(2);
    expect(told[1]?.text).toContain('added a line');
    expect(told[1]?.text).toContain('mind the roots');
    const second = await pair();
    tick += 1;
    await topics.addWords('asks', second.mine, 'I meant the front one', meta());
    for (const ferret of ['theo', 'mara']) {
      const got = await sentTo(ferret, 'I meant the front one');
      expect(got.map(each => each.text.includes(`^${second.mine}`))).toEqual([true]);
    }
    expect(await standsAt(second.theirs)).toEqual([num(second.mine)]);
    expect(await stateOf(mine)).toBe('archived');
  });

  test('a secret value in my words is masked before they stand on theirs', async () => {
    const { theirs } = await pair({ now: 'The key is hunter2-secret now.\n\nPick the one you want.' });
    const tabs = JSON.stringify((await read(theirs)).page?.tabs);
    expect(tabs).toContain('[secret]');
    expect(tabs).not.toContain('hunter2-secret');
    rig.secrets.push('hunter2-secret');
    await answer(theirs, { type: 'words', text: 'use hunter2-secret then' });
    rig.secrets.length = 0;
    expect(await sentTo('theo', 'hunter2-secret then')).toHaveLength(1);
    const told = await heard(theirs);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).not.toContain('hunter2-secret');
  });
});

describe('nobody answered it there', () => {
  test('withdrawn by its ferret: mine is open again once, on its own topic, and two passes at once tell it once', async () => {
    const { mine, theirs } = await pair();
    await close(theirs, 'theo', 'withdrawn');
    expect(await stateOf(mine)).toBe('archived');
    const other = service();
    await Promise.all([pass(), other.standingPass()]);
    expect(await stateOf(mine)).toBe('open');
    expect((await sentTo('mara', `^${mine} is open again`)).map(each => each.hold)).toEqual([true]);
    expect(await pass()).toBe(0);
    await answer(mine);
    expect(await stateOf(mine)).toBe('answered');
  });

  test('its lead above closed it: open again; the owner put it away: mine hears it and stays away', async () => {
    const theirs = await item('theo');
    const mine = await item('mara');
    await join('mara', mine, theirs);
    rig.leads.set('theo', 'boss');
    await close(theirs, 'boss', 'dismissed');
    rig.leads.delete('theo');
    await pass();
    expect(await stateOf(mine)).toBe('open');
    const put = await pair();
    await close(put.theirs, 'device:phone', 'dismissed');
    const told = await heard(put.theirs);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('put');
    expect(told[0]?.text).toContain('do not ask it again');
    await pass();
    expect(await stateOf(put.mine)).toBe('archived');
    expect(await heard(put.theirs)).toHaveLength(1);
  });

  test('the owner stopped its ferret and closed all it had: nobody judged this question, so mine is open again', async () => {
    const { mine, theirs } = await pair();
    tick += 1;
    await rig.service().close('asks', theirs, { reason: 'dismissed', withItsFerret: true }, meta());
    expect(await heard(theirs)).toEqual([]);
    await pass();
    expect(await stateOf(mine)).toBe('open');
    expect(await heard(theirs)).toEqual([]);
  });

  test('its ferret finished it without an answer: it asks nothing any more, so mine is open again', async () => {
    const { mine, theirs } = await pair();
    tick += 1;
    await topics.finishAgenda(theirs, 'It was done another way.', meta('theo'));
    await pass();
    expect(await stateOf(mine)).toBe('open');
  });

  test('theirs was made a Request since: no answer of it is told, and mine is open again', async () => {
    const { mine, theirs } = await pair();
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'k')",
      num(theirs),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    await pass();
    expect(await stateOf(mine)).toBe('open');
    expect(await heard(theirs)).toEqual([]);
  });

  test('a yes hangs on theirs since: the answer is told to nobody, and mine is open again', async () => {
    const { mine, theirs } = await pair();
    const plan = await item('theo');
    await write(
      'INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES (?, ?, ?)',
      HOLDS,
      `${String(num(theirs))}/${String(num(plan)).padStart(12, '0')}/yes`,
      num(plan),
    );
    await answer(theirs);
    expect(await heard(theirs)).toEqual([]);
    await write('DELETE FROM raise_keys WHERE raiser = ?', HOLDS);
    await pass();
    expect(await stateOf(mine)).toBe('open');
    expect(await heard(theirs)).toEqual([]);
  });

  test('theirs was made a Request, and its answer landed without mine: the pass tells nothing of it, and mine is open again', async () => {
    const { mine, theirs } = await pair();
    const plan = await item('theo');
    // Held back in the commit of the answer, and the number that says so is put back: only the pass can tell it now.
    await write(
      'INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES (?, ?, ?)',
      HOLDS,
      `${String(num(theirs))}/${String(num(plan)).padStart(12, '0')}/yes`,
      num(plan),
    );
    await answer(theirs);
    await write('DELETE FROM raise_keys WHERE raiser = ?', HOLDS);
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands.heard', 0) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'late')",
      num(theirs),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    expect(await stateOf(mine)).toBe('archived');
    await pass();
    expect(await stateOf(mine)).toBe('open');
    expect(await heard(theirs)).toEqual([]);
  });

  test('its topic is closed or its ferret stopped: theirs still asks, so mine goes on standing', async () => {
    const { mine, theirs } = await pair();
    facts.theo = { project: 'garden', stoppedAt: new Date(START - 200 * HOUR).toISOString() };
    await write("UPDATE asks SET state = 'archived' WHERE id = ?", num(await topicOf('theo')));
    topicBy.delete('theo');
    expect(await pass()).toBe(0);
    expect(await standsAt(theirs)).toEqual([num(mine)]);
  });
});

describe('a lead closes the item that another lead’s question stands with', () => {
  test('mine is open again by itself, and the Undo of the close says so and how to join it again', async () => {
    const { mine, theirs } = await pair();
    facts.theo = { project: 'garden', parent: 'boss' };
    tick += 1;
    expect(await topics.closeItem('boss', theirs as AskId, { why: 'the plan changed' })).toMatchObject({
      closed: true,
    });
    await pass();
    expect(await stateOf(mine)).toBe('open');
    const back = await undo('boss', theirs);
    expect(back.notes).toEqual([
      `^${mine} is open too: join it again with fy agenda merge ${mine} --into ${theirs} --same`,
    ]);
    expect(await stateOf(theirs)).toBe('open');
  });
});

describe('a lead closes the one an item made with --same-as stands with', () => {
  test('it opens by itself, and the Undo of the close names it', async () => {
    const theirs = await item('theo');
    tick += 1;
    const made = await topics.createItem(
      'asks',
      { item: document(await topicOf('mara')), sameAs: { id: theirs, why: 'the same question' } } as never,
      meta('mara'),
      { near: false },
    );
    facts.theo = { project: 'garden', parent: 'boss' };
    tick += 1;
    expect(await topics.closeItem('boss', theirs, { why: 'the plan changed' })).toMatchObject({ closed: true });
    await pass();
    expect(await stateOf(made.id)).toBe('open');
    const back = await undo('boss', theirs);
    expect(back.notes).toEqual([
      `^${made.id} is open too: join it again with fy agenda merge ${made.id} --into ${theirs} --same`,
    ]);
  });
});

describe('an older build, a chain and the way back', () => {
  test('an answer an older build took is told by the pass, once; words of before the join and an old join never', async () => {
    const { mine, theirs } = await pair();
    const heardAt = Number(
      (
        await rows(
          "SELECT json_extract(content_json, '$.tidy.stands.heard') AS n FROM ask_versions WHERE ask_id = ? ORDER BY v DESC",
          [num(mine)],
        )
      )[0]?.n,
    );
    await answer(theirs);
    // As the older build leaves it: the answer is there, the number is not moved and nothing was told to the other.
    await write("DELETE FROM outbox WHERE effect_id LIKE 'stands:%'");
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands', json_object('heard', ?)) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      heardAt,
      num(mine),
      num(mine),
    );
    await write("UPDATE ask_objects SET verify_pending = verify_pending || '+stands' WHERE ask_id = ?", num(mine));
    await Promise.all([pass(), service().standingPass()]);
    expect((await heard(theirs)).map(each => each.text.includes('only this week'))).toEqual([true]);
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');

    // The older build took the answer AND its ferret wrote a new round: the answer is told, never beside a question it was not given to.
    const anew = await pair();
    const seen = Number(
      (
        await rows(
          "SELECT json_extract(content_json, '$.tidy.stands.heard') AS n FROM ask_versions WHERE ask_id = ? ORDER BY v DESC",
          [num(anew.mine)],
        )
      )[0]?.n,
    );
    await answer(anew.theirs);
    await write("DELETE FROM outbox WHERE effect_id LIKE 'stands:%'");
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands', json_object('heard', ?)) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      seen,
      num(anew.mine),
      num(anew.mine),
    );
    await write("UPDATE ask_objects SET verify_pending = verify_pending || '+stands' WHERE ask_id = ?", num(anew.mine));
    tick += 1;
    const { etag } = await read(anew.theirs);
    const next = document(await topicOf('theo'), {
      title: 'Which seeds go there',
      options: [{ label: 'Beans' }, { label: 'Peas' }],
      recommended: 'Beans',
      now: `It goes south. ${signs()}\n\nPick the seeds.`,
    });
    await topics.replaceItem('asks', anew.theirs, { etag, item: next } as never, meta('theo'));
    await pass();
    const [alone] = await heard(anew.theirs);
    expect(alone?.text).toContain('only this week');
    expect(alone?.text).toContain(`the question was written anew since, read ^${anew.theirs}`);
    expect(alone?.text).not.toContain('Which seeds go there');
    expect(alone?.text).not.toContain('Beans');

    const old = await pair();
    await write(
      "UPDATE ask_versions SET content_json = json_remove(content_json, '$.tidy.stands') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(old.mine),
      num(old.mine),
    );
    await close(old.theirs, 'theo', 'withdrawn');
    await pass();
    expect(await stateOf(old.mine)).toBe('archived');
    expect(await heard(old.theirs)).toEqual([]);
  });

  test('theirs goes further into a third: the answer there reaches all three once; closed there, the middle one opens and mine stands with it', async () => {
    const { mine, theirs } = await pair();
    const third = await item('ivo');
    await join('theo', theirs, third);
    expect(await standsAt(third)).toEqual([num(theirs), num(mine)]);
    await answer(third);
    expect(await heard(third)).toHaveLength(1);
    expect((await sentTo('theo', `^${third}`)).filter(each => each.id.startsWith('stands:'))).toHaveLength(1);
    expect(await pass()).toBe(0);

    const next = await pair();
    const end = await item('ivo');
    await join('theo', next.theirs, end);
    await close(end, 'ivo', 'withdrawn');
    await pass();
    expect([await stateOf(next.theirs), await stateOf(next.mine)]).toEqual(['open', 'archived']);
    expect(await standsAt(next.theirs)).toEqual([num(next.mine)]);
    await answer(next.theirs);
    expect(await heard(next.theirs)).toHaveLength(1);
  });

  test('the owner joins theirs into a third: mine still hears one answer, once', async () => {
    const { mine, theirs } = await pair();
    const third = await item('ivo');
    tick += 1;
    await topics.joinItems('host', third, { from: [theirs], same: true });
    // The owner's own join leaves an open question of a living ferret open: mine stands with it as before.
    const open = (await stateOf(theirs)) === 'open';
    await answer(open ? theirs : third);
    expect((await sentTo('mara', '^')).filter(each => each.id.startsWith(`stands:${mine}:`))).toHaveLength(1);
    expect(await pass()).toBe(0);
  });

  test('taken back after the answer: open on its own, and no old answer comes', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    expect(await undo('mara', mine)).toMatchObject({ undone: true });
    expect(await stateOf(mine)).toBe('open');
    await pass();
    expect(await heard(theirs)).toHaveLength(1);
    expect(await standsAt(theirs)).toEqual([]);
    expect(await stateOf(theirs)).toBe('answered');
  });

  test('who else hears of it cannot be read: the answer stands, and the pass tells the other', async () => {
    const { theirs } = await pair();
    namesFail = true;
    await answer(theirs).finally(() => {
      namesFail = false;
    });
    expect(await stateOf(theirs)).toBe('answered');
    expect(await heard(theirs)).toEqual([]);
    await pass();
    expect(await heard(theirs)).toHaveLength(1);
  });

  test('a pass reads on after a full read, one that cannot be read holds nobody up, and one whose other is gone is open again', async () => {
    const [broken, second, lost] = [await pair(), await pair(), await pair()];
    for (const each of [broken, second]) await close(each.theirs, 'theo', 'withdrawn');
    const body = String(
      (await rows('SELECT body_json FROM ask_objects WHERE ask_id = ?', [num(broken.mine)]))[0]?.body_json,
    );
    await write("UPDATE ask_objects SET body_json = 'x' WHERE ask_id = ?", num(broken.mine));
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.into', 'A999999') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(lost.mine),
      num(lost.mine),
    );
    const warned: string[] = [];
    expect(await topics.standingPass(message => void warned.push(message), 1)).toBe(3);
    expect(warned).toEqual([expect.stringContaining(`the question ${broken.mine} that stands with another`)]);
    expect([await stateOf(broken.mine), await stateOf(second.mine), await stateOf(lost.mine)]).toEqual([
      'archived',
      'open',
      'open',
    ]);
    await write('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?', body, num(broken.mine));
    await pass();
    expect(await stateOf(broken.mine)).toBe('open');
  });

  test('an answer starts a ferret that sleeps by a line of its own, a running one hears the answer alone, and nothing else starts anybody', async () => {
    const asleep = new Set(['mara']);
    let loading = false;
    const tried: {
      readonly id: string;
      readonly text: string;
      readonly options: { readonly mayStart: boolean; readonly answeredAt?: string; readonly from?: string };
    }[] = [];
    const drainer = new OutboxDrainer({
      store: rig.store(),
      delivery: () =>
        ({
          send: async (ferret: string, text: string, id: string, options: (typeof tried)[number]['options']) => {
            if (ferret !== 'mara') return;
            tried.push({ id, text, options });
            if (loading) throw new Error('the ferrets are still loading');
            if (asleep.has(ferret) && !options.mayStart) throw new AskFerretStoppedError('it is stopped');
            asleep.delete(ferret);
          },
        }) as never,
      nowMs: () => Date.now() - 3_600_000,
      warn: () => undefined,
    });
    const drain = async () => {
      tried.length = 0;
      await drainer.drain();
      return [...tried];
    };
    await write('DELETE FROM outbox');
    const one = await pair();
    await answer(one.theirs);
    const [act] = await rows('SELECT at FROM ask_acts WHERE ask_id = ?', [num(one.theirs)]);
    // Nobody knows yet whether it is stopped: nothing is started.
    loading = true;
    expect((await drain()).map(each => each.options.mayStart)).toEqual([false]);
    loading = false;
    const [refused, wake, words, ...more] = [...(await drain()), ...(await drain())];
    expect(more).toEqual([]);
    expect(refused).toMatchObject({ id: words?.id as string, options: { mayStart: false, from: 'theo' } });
    expect(wake).toEqual({
      id: `tell:asks:wake:${words?.id}`,
      text: `^${one.mine} was answered with ^${one.theirs}, which it stood with. What was said comes as a message of Name-theo; to read it now: fy topic agenda show ${one.theirs}`,
      options: { mayStart: true, answeredAt: act?.at as string },
    });
    expect(words?.text).toContain('only this week');
    expect(words?.options).toEqual({ mayStart: false, from: 'theo' });

    // It runs: the answer alone.
    const two = await pair();
    await answer(two.theirs);
    expect((await drain()).map(each => each.id.startsWith('stands:'))).toEqual([true]);

    // Asleep again. What is put away, asked back, or was only a Got it starts nobody; words said on the old number do.
    asleep.add('mara');
    const [away, back, got] = [await pair(), await pair(), await pair(TELLS, TELLS)];
    await close(away.theirs, 'device:phone', 'dismissed');
    const asked = { effect: 'needs-info', text: 'which one is nearer' } as const;
    await rig
      .service()
      .answerAgenda('asks', back.theirs, asked, (await read(back.theirs)).etag, meta(), () => undefined);
    await answer(got.theirs, { type: 'got-it', text: 'thank you' });
    expect(
      (await heard(back.theirs)).length + (await heard(got.theirs)).length + (await heard(away.theirs)).length,
    ).toBe(3);
    expect((await drain()).filter(each => each.options.mayStart)).toEqual([]);
    const old = await pair();
    tick += 1;
    await topics.addWords('asks', old.mine, 'said on the old number', meta());
    expect((await drain()).filter(each => each.options.mayStart).map(each => each.text)).toEqual([
      expect.stringContaining(`^${old.mine} was answered`),
    ]);
  });

  test('twenty answers and a start: nothing is told twice', async () => {
    const pairs: string[] = [];
    for (let n = 0; n < 20; n += 1) {
      const { theirs } = await pair();
      await answer(theirs);
      pairs.push(theirs);
    }
    const count = async () =>
      (await rows("SELECT count(*) AS n FROM outbox WHERE effect_id LIKE 'stands:%'")).map(each => each.n);
    const before = await count();
    await rig.restart();
    topics = service();
    expect(await pass()).toBe(0);
    expect(await count()).toEqual(before);
    expect(new Set(pairs).size).toBe(20);
  });

  test('taken back by its own ferret: open, off the tabs of theirs, and an answer there is told no more', async () => {
    const { mine, theirs } = await pair();
    expect(await undo('mara', mine)).toMatchObject({ undone: true });
    expect(await stateOf(mine)).toBe('open');
    expect((await read(theirs)).page?.tabs ?? []).toEqual([]);
    await answer(theirs);
    await pass();
    expect(await heard(theirs)).toEqual([]);
    expect(await stateOf(mine)).toBe('open');
  });

  test('its ferret writes theirs anew without my tab: the tab stays, and the answer is told with the question the owner read', async () => {
    const { theirs } = await pair({ title: 'Where the gate goes' });
    const { etag } = await read(theirs);
    tick += 1;
    const again = document(await topicOf('theo'), {
      title: 'Which side for the gate',
      now: `It is one gate. ${signs()}\n\nPick a side.`,
    });
    await topics.replaceItem('asks', theirs, { etag, item: again } as never, meta('theo'));
    expect(JSON.stringify((await read(theirs)).page?.tabs)).toContain('Where the gate goes');
    await answer(theirs);
    expect((await heard(theirs))[0]?.text).toContain('Which side for the gate');
  });
});

describe('what is refused, and mine stays as it is', () => {
  test('without --same, of another project, a ferret stopped a short while ago, nothing said why', async () => {
    const theirs = await item('theo');
    const mine = await item('mara');
    const plain = await refusal(join('mara', mine, theirs, false));
    expect(plain).toContain('is of Name-theo');
    expect(plain).toContain('say it again with --same');
    expect(await refusal(topics.joinItems('mara', theirs, { from: [mine], same: true }))).toContain('--why');
    facts.theo = { project: 'shed' };
    expect(await refusal(join('mara', mine, theirs))).toContain('one project');
    facts.theo = { project: 'garden', stoppedAt: new Date(START - HOUR).toISOString() };
    const stopped = await refusal(join('mara', mine, theirs));
    expect(stopped).toContain('who is stopped');
    expect(stopped).toContain(`^${mine} stays as it is`);
    expect(stopped).not.toContain('write to');
    facts.theo = { project: 'garden', stoppedAt: new Date(START - 200 * HOUR).toISOString() };
    expect(await join('mara', mine, theirs)).toMatchObject({ joined: [mine] });
    expect(await standsAt(theirs)).toEqual([num(mine)]);
  });

  test("theirs into mine is never done, nor a helper's, nor one the owner answered or wrote on", async () => {
    const theirs = await item('theo');
    const mine = await item('mara');
    expect(await refusal(join('mara', theirs, mine))).toContain(`^${theirs}`);
    facts.mara = { project: 'garden', parent: 'odo' };
    expect(await refusal(join('mara', mine, theirs))).toContain('helper');
    facts.mara = { project: 'garden' };
    await answer(theirs);
    expect(await refusal(join('mara', mine, theirs))).toContain('does not wait for the owner now');
    const other = await item('theo');
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, 1, 'device:phone', 'hm', ?)",
      num(mine),
      clock.now(),
    );
    expect(await refusal(join('mara', mine, other))).toContain('answered or wrote on');
    expect(await stateOf(mine)).toBe('open');
  });

  test('money, deleting and going public, a Request and what only tells', async () => {
    const mine = await item('mara');
    const plain = await item('theo');
    for (const shape of [
      { title: 'Buy the bench for $40' },
      { title: 'The till for 300 dollars' },
      { title: 'Buy the till' },
      { title: 'Delete the old list' },
      { title: 'Publish the garden plan' },
      { after: 'Then it is paid.' },
      { options: [{ label: 'Yes', detail: 'It deletes the old plan.' }, { label: 'No' }], recommended: 'No' },
      { after: 'Then the page goes live for everyone.' },
    ] as readonly Shape[]) {
      const theirs = await item('theo', shape);
      expect(await refusal(join('mara', mine, theirs))).toContain('money, deleting something or going public');
      const own = await item('mara', shape);
      expect(await refusal(join('mara', own, plain))).toContain('money, deleting something or going public');
    }
    expect(await refusal(join('mara', mine, await item('theo', TELLS)))).toContain('a Got it there would be no answer');
    expect(await join('mara', await item('mara', TELLS), await item('theo'))).toMatchObject({ tabs: 1 });
    expect(await stateOf(mine)).toBe('open');
  });

  test('a question about a price is no act and goes, both ways; of one that only tells, what follows its Got it counts', async () => {
    for (const [one, two] of [
      ['Pay of the driver', 'Fruit delivery driver cost'],
      ['Fruit delivery driver cost', 'Pay of the driver'],
    ] as const)
      expect(await join('mara', await item('mara', { title: one }), await item('theo', { title: two }))).toMatchObject({
        open: [],
        tabs: 1,
      });
    for (const after of ['Tell me your town and I can work out a cost per order.', 'The fee is in the table.'])
      expect(await join('mara', await item('mara', { ...TELLS, after }), await item('theo', TELLS))).toMatchObject({
        tabs: 1,
      });
    for (const after of [
      'Then the old bench is deleted from the list.',
      'Then I delete the list.',
      'Then I buy the till.',
      'Then I pay the invoice.',
      'Then I charge the card.',
      'Then 40 dollars go.',
    ])
      expect(await refusal(join('mara', await item('mara', { ...TELLS, after }), await item('theo', TELLS)))).toContain(
        'money, deleting',
      );
  });

  test('my words do not fit, no tab is free, a secret in my title, a Request of mine; and writing on mine says where it stands', async () => {
    const theirs = await item('theo');
    const page = (id: string, size = 40) => ({
      id,
      title: `Page ${id}`,
      body: 'Long words. '.repeat(Math.ceil(size / 12)),
    });
    const long = await item('mara', { tabs: [page('one', 12_000), page('two', 12_000)] } as never);
    expect(await refusal(join('mara', long, theirs))).toContain(`has no room for the words of ^${long}`);
    const full = await item('theo', { tabs: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => page(id)) } as never);
    expect(await refusal(join('mara', await item('mara'), full))).toContain('has no room for another tab');
    const named = await item('mara', { title: 'Where hunter2-secret goes' });
    const said = await refusal(join('mara', named, theirs));
    expect(said).toContain('holds a secret value');
    expect(said).not.toContain('hunter2');
    const request = await item('mara');
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'k2')",
      num(request),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    expect(await refusal(join('mara', request, theirs))).toContain('more than a plain question');
    const mine = await item('mara');
    await join('mara', mine, theirs);
    const late = await refusal(topics.finishAgenda(mine, 'It is done.', meta('mara')));
    expect(late).toContain(`^${mine} stands with ^${theirs} of another ferret`);
    expect(late).toContain(`fy agenda merge --undo ${mine}`);
  });

  test('three stand with one, the fourth is refused with the way', async () => {
    const theirs = await item('theo');
    for (const ferret of ['mara', 'ivo', 'nell']) await join(ferret, await item(ferret), theirs);
    expect(await standsAt(theirs)).toHaveLength(MAX_STANDING);
    const ctx = { deps: { store: rig.store(), asks: rig.service(), clock } } as never;
    const free = await item('odo');
    // Whoever offers the join asks the same rules.
    expect(await hasRoomForOneMore(ctx, num(theirs), num(free))).toBe(false);
    const other = await item('ivo');
    expect([await hasRoomForOneMore(ctx, num(free), num(other)), await mayStand(ctx, num(free))]).toEqual([true, true]);
    expect(await hasRoomForOneMore(ctx, num(await item('odo', TELLS)), num(other))).toBe(false);
    expect(await mayStand(ctx, num(await item('odo', { title: 'Buy the bench for $40' })))).toBe(false);
    expect(await refusal(join('odo', await item('odo'), theirs))).toContain('3 questions of other ferrets stand with');
    await answer(theirs);
    for (const ferret of ['mara', 'ivo', 'nell'])
      expect((await sentTo(ferret, `^${theirs}`)).filter(each => each.id.startsWith('stands:'))).toHaveLength(1);
  });
});

test('answer and join in the same moment: both orders end with the answer told once or the question open', async () => {
  for (let n = 0; n < 4; n += 1) {
    const theirs = await item('theo');
    const mine = await item('mara');
    const [joined] = await Promise.allSettled(
      n % 2 === 0
        ? [join('mara', mine, theirs), answer(theirs)]
        : [join('mara', mine, theirs), Promise.resolve().then(async () => await answer(theirs))],
    );
    await pass();
    const told = await heard(theirs);
    const answered = (await stateOf(theirs)) === 'answered';
    if (joined?.status === 'fulfilled' && answered) expect(told).toHaveLength(1);
    if (joined?.status === 'rejected') expect(await stateOf(mine)).toBe('open');
    expect(told.length).toBeLessThan(2);
  }
});

test('with nothing due the pass reads one plan by the index and settles nothing', async () => {
  const { mine } = await pair();
  const plan = planStandingDue(0, 100);
  expect(await rig.store().rows(plan)).toEqual([]);
  const explained = await rig
    .store()
    .rows<{ detail: string }>({ sql: `EXPLAIN QUERY PLAN ${plan.sql}`, params: plan.params });
  expect(explained.map(each => each.detail).join('\n')).toContain('ask_objects_verify');
  await settleStanding(
    { deps: { store: rig.store(), asks: rig.service(), clock, publish: { changed: () => undefined } } } as never,
    num(mine),
  );
  expect(await stateOf(mine)).toBe('archived');
});
