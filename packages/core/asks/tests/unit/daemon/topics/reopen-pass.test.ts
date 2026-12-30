/**
 * THE PASS THAT OPENS WHAT IS JOINED ALREADY BETWEEN FERRETS, on a real `asks.sqlite`, made-up names. The joined state is the one an older build wrote: its
 * rows are made by the door that builds it (`fy agenda merge --same`), so what the pass reads is exactly what public wrote. The proof that decides: each
 * question is open again at its own ferret once, with everything that was written on it; what the owner answered stays answered and is handed over once; and
 * nothing is asked twice.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { type AskId, AskFerretStoppedError, type ItemDocument } from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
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
  return await topics.reopenPass(message => {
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

const waitsOn = async (id: string) =>
  String((await rows('SELECT waiting FROM asks WHERE id = ?', [num(id)]))[0]?.waiting);
const toldOpened = async (ferret: string, id: string) =>
  (await sentTo(ferret, `^${id} is open again`)).filter(each => each.id.startsWith('reopened:'));

describe("a question that stood with another ferret's opens again at its own ferret", () => {
  test('open, once, by itself: its words stay, the tab leaves the other, its ferret is told in one quiet line, and twice is the same as once', async () => {
    const { mine, theirs } = await pair();
    const before = await read(mine);
    expect(await stateOf(mine)).toBe('archived');
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await waitsOn(mine)).toBe('owner');
    const after = await read(mine);
    expect(after.agenda.title).toBe(before.agenda.title);
    expect(after.agenda.rounds).toEqual(before.agenda.rounds);
    expect(JSON.stringify((await read(theirs)).page?.tabs ?? [])).not.toContain(before.agenda.title);
    const told = await toldOpened('mara', mine);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ hold: true });
    expect(told[0]?.text).toContain(`^${theirs} of another ferret`);
    expect(await pass()).toBe(0);
    expect(await toldOpened('mara', mine)).toHaveLength(1);
    // Theirs is untouched: the owner is asked it as before.
    expect(await stateOf(theirs)).toBe('open');
  });

  test('an Undo that comes after the pass is refused: the join is used up', async () => {
    const { mine } = await pair();
    await pass();
    const sentence = await refusal(undo('mara', mine));
    expect(sentence).toContain('there is no join');
  });

  test('a join the owner made stays; so does one inside a ferret and a notice that only tells', async () => {
    const theirs = await item('theo');
    const owners = await item('mara');
    tick += 1;
    await topics.joinItems('host', theirs, { from: [owners], why: 'the same question', same: true });
    const notice = await item('ivo', TELLS);
    const noticeInto = await item('theo', TELLS);
    await join('ivo', notice, noticeInto);
    expect(await pass()).toBe(0);
    expect(await stateOf(owners)).toBe('archived');
    expect(await stateOf(notice)).toBe('archived');
  });

  test('a ferret that is only stopped gets its question open again, one that ended for good keeps it joined', async () => {
    const stopped = await pair();
    facts.mara = { project: 'garden', stoppedAt: new Date(START).toISOString() };
    expect(await pass()).toBe(1);
    expect(await stateOf(stopped.mine)).toBe('open');
    facts.mara = { project: 'garden' };
    const gone = await pair();
    (facts.mara as Record<string, unknown>).ended = true;
    expect(await pass()).toBe(0);
    expect(await stateOf(gone.mine)).toBe('archived');
  });

  test("items only tied to another ferret's are untied, each back on its own topic; those of a lead and its helper stay tied", async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const theirs = await item('theo');
    const mine = await item('mara');
    const topicBefore = String(
      (await rows('SELECT topic_id FROM ask_objects WHERE ask_id = ?', [num(mine)]))[0]?.topic_id,
    );
    tick += 1;
    await topics.joinItems('boss', theirs, { from: [mine], why: 'the same question' });
    expect(await stateOf(mine)).toBe('open');
    expect(await pass()).toBe(1);
    expect(String((await rows('SELECT topic_id FROM ask_objects WHERE ask_id = ?', [num(mine)]))[0]?.topic_id)).toBe(
      topicBefore,
    );
    expect(await pass()).toBe(0);
    // A lead and the helper below it keep theirs.
    facts.theo = { project: 'garden', parent: 'mara' };
    const own = await item('mara');
    const helper = await item('theo');
    tick += 1;
    await topics.joinItems('mara', helper, { from: [own], why: 'the same question' });
    expect(await pass()).toBe(0);
  });
});

describe('what the owner said on the end', () => {
  const unheard = async (mine: string) =>
    await write(
      `UPDATE ask_versions SET content_json = json_set(json_remove(content_json, '$.tidy.stands.done'), '$.tidy.stands.heard', 0)
        WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
      num(mine),
      num(mine),
    );

  test('an answer there that its ferret did not hear is handed over once and the item stays closed with it', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    await write("DELETE FROM outbox WHERE effect_id LIKE 'stands:%'");
    await unheard(mine);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('archived');
    const told = (await sentTo('mara', `^${theirs}`)).filter(each => each.id.startsWith('reopen-heard:'));
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('nothing is asked twice');
    expect(await pass()).toBe(0);
    expect((await sentTo('mara', `^${theirs}`)).filter(each => each.id.startsWith('reopen-heard:'))).toHaveLength(1);
  });

  test('an answer that was handed over already is not handed over again, and "Not needed" by the owner is an answer too', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    const heardBefore = (await sentTo('mara', `^${theirs}`)).length;
    expect(await pass()).toBe(0);
    expect((await sentTo('mara', `^${theirs}`)).length).toBe(heardBefore);
    expect(await stateOf(mine)).toBe('archived');
    const away = await pair();
    await close(away.theirs, 'device:phone', 'dismissed');
    expect(await pass()).toBe(0);
    expect(await stateOf(away.mine)).toBe('archived');
    // Clear all by the owner on the end counts the same, and so does Not needed on a ferret that is stopped: nothing is asked twice.
    facts.theo = { project: 'garden', stoppedAt: new Date(START).toISOString() };
    const cleared = await item('theo');
    const clearedMine = await item('mara');
    await join('mara', clearedMine, cleared);
    tick += 1;
    await rig
      .service()
      .close(
        'asks',
        cleared as AskId,
        { reason: 'dismissed' },
        { requestId: `agenda.clear:${cleared}` as never, by: 'host' },
      );
    const notNeeded = await item('theo');
    const notNeededMine = await item('mara');
    await join('mara', notNeededMine, notNeeded);
    await close(notNeeded, 'device:phone', 'dismissed');
    expect(await pass()).toBe(0);
    expect(await stateOf(clearedMine)).toBe('archived');
    expect(await stateOf(notNeededMine)).toBe('archived');
  });

  test('the other put away by its ferret, a lead above it, or with the stop window of its ferret opens it', async () => {
    const own = await pair();
    await close(own.theirs, 'theo', 'withdrawn');
    expect(await pass()).toBe(1);
    expect(await stateOf(own.mine)).toBe('open');
    const led = await pair();
    rig.leads.set('theo', 'boss');
    await close(led.theirs, 'boss', 'dismissed');
    rig.leads.delete('theo');
    expect(await pass()).toBe(1);
    expect(await stateOf(led.mine)).toBe('open');
    const swept = await pair();
    tick += 1;
    await rig.service().close(
      'asks',
      swept.theirs as AskId,
      { reason: 'dismissed', withItsFerret: true },
      {
        requestId: `agenda.stopped:${swept.theirs}` as never,
        by: 'host',
      },
    );
    expect(await pass()).toBe(1);
    expect(await stateOf(swept.mine)).toBe('open');
  });

  test('a chain A into B into C (three ferrets): A and B open, each at its own ferret, and C is the end whose answer is read', async () => {
    const c = await item('theo');
    const b = await item('mara');
    const a = await item('ivo');
    await join('ivo', a, b);
    await join('mara', b, c);
    expect(await stateOf(a)).toBe('archived');
    expect(await pass()).toBe(2);
    expect(await stateOf(a)).toBe('open');
    expect(await stateOf(b)).toBe('open');
    expect(await stateOf(c)).toBe('open');
    expect(await toldOpened('ivo', a)).toHaveLength(1);
    expect(await toldOpened('mara', b)).toHaveLength(1);
  });
});

describe('a daemon that ended in the middle', () => {
  test('finds the rest: what was opened stays open and what is left opens, never twice', async () => {
    const one = await pair();
    const two = await pair();
    expect(
      await topics.reopenPass(message => {
        throw new Error(message);
      }, 1),
    ).toBe(1);
    expect([await stateOf(one.mine), await stateOf(two.mine)].filter(state => state === 'open')).toHaveLength(1);
    expect(await pass()).toBe(1);
    expect(await stateOf(one.mine)).toBe('open');
    expect(await stateOf(two.mine)).toBe('open');
    expect(await pass()).toBe(0);
  });
});
