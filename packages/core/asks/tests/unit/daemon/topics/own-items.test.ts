/**
 * AN ITEM BELONGS TO ITS FERRET, on a real `asks.sqlite`, made-up names: no ferret joins its item with another ferret's, living, stopped or ended. A lead does it for
 * its helpers, and the owner may.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { type AskId, type ItemDocument } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 30, 9, 0, 0);
interface Facts {
  readonly project?: string;
  readonly parent?: string;
  readonly stoppedAt?: string;
  readonly ended?: boolean;
}
let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
let facts: Record<string, Facts> = {};
const clock = { now: () => new Date(START + tick * 1000).toISOString() };
const name = async (ferret: string): Promise<string> => `Name-${ferret}`;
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
interface Sent {
  readonly id: string;
  readonly ferret: string;
  readonly text: string;
}
const sentTo = async (ferret: string, words: string): Promise<readonly Sent[]> =>
  (await rows("SELECT effect_id, payload FROM outbox WHERE kind = 'deliver' ORDER BY rowid"))
    .map(each => ({ id: String(each.effect_id), ...(JSON.parse(String(each.payload)) as Omit<Sent, 'id'>) }))
    .filter(each => each.ferret === ferret && each.text.includes(words));

describe('an item belongs to its ferret: none is joined into another ferret’s any more', () => {
  test('living, stopped long ago or ended, with --same and without: refused with one sentence, and both stay as they are', async () => {
    const theirs = await item('theo');
    const mine = await item('mara');
    const before = await rows('SELECT id, version, state FROM asks WHERE id IN (?, ?) ORDER BY id', [
      num(theirs),
      num(mine),
    ]);
    const tabs = (await read(theirs)).page?.tabs;
    for (const state of [{}, { stoppedAt: new Date(START - 73 * HOUR).toISOString() }, { ended: true }] as const) {
      facts.theo = { project: 'garden', ...state };
      for (const same of [true, false]) {
        const said = await refusal(join('mara', mine, theirs, same));
        expect(said).toBe(
          `^${theirs} is another ferret's, and an item belongs to its ferret: look only for doubles of your own`,
        );
        // Nor theirs into mine: what the owner wrote there belongs to the ferret they said it to.
        expect(await refusal(join('mara', theirs, mine, same))).toBe(said);
      }
    }
    expect(
      await rows('SELECT id, version, state FROM asks WHERE id IN (?, ?) ORDER BY id', [num(theirs), num(mine)]),
    ).toEqual(before);
    expect((await read(theirs)).page?.tabs).toEqual(tabs);
    // Two questions, two answers, each to its ferret.
    await answer(theirs);
    await answer(mine);
    expect((await sentTo('theo', `^${theirs}`)).filter(each => each.id.startsWith('deliver:'))).toHaveLength(1);
    expect((await sentTo('mara', `^${mine}`)).filter(each => each.id.startsWith('deliver:'))).toHaveLength(1);
    expect(await sentTo('mara', `^${theirs}`)).toEqual([]);
  });

  test('a lead joins its own with one of a helper below it, and the owner any two', async () => {
    facts.theo = { project: 'garden', parent: 'mara' };
    const [own, below] = [await item('mara'), await item('theo')];
    expect(await join('mara', below, own)).toMatchObject({ joined: [below], open: [] });
    facts.theo = { project: 'garden' };
    const [mine, theirs] = [await item('mara'), await item('theo')];
    expect(await join('host', mine, theirs)).toMatchObject({ joined: [mine], open: [] });
  });

  test('a body that names another ferret’s item to stand with is refused by one sentence, and nothing is made', async () => {
    const theirs = await item('theo');
    const count = async () => (await rows('SELECT count(*) AS n FROM asks'))[0]?.n;
    const topic = await topicOf('mara');
    const before = await count();
    for (const where of [{ topic }, { topic: undefined, newTopic: `Corner ${signs()}` }])
      expect(
        await refusal(
          topics.createItem(
            'asks',
            { item: { ...document(topic), ...where }, sameAs: { id: theirs, why: 'the same' } } as never,
            meta('mara'),
            { near: true },
          ),
        ),
      ).toBe(`^${theirs}: an item belongs to its ferret. Ask your own, and look only for doubles of your own`);
    expect(await count()).toBe(before as number);
  });
});
