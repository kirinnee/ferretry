import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { OWN_NAMED, OWN_OPEN_SQL } from '../../../../daemon/lib/topics/own-open.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/** THE LIST IN THE ANSWER TO A NEW ITEM: what the SAME ferret has asked already. Another ferret's is never named: an item belongs to its ferret. */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let listFails = false;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const store = rig.store();
  topics = new TopicsService({
    store: new Proxy(store, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return async (...args: readonly [{ readonly sql?: string }]) => {
          if (listFails && key === 'rows' && args[0].sql === OWN_OPEN_SQL) throw new Error('the list cannot be read');
          return await (value.apply(target, args) as Promise<unknown>);
        };
      },
    }),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
    ferretFacts: async ferret => {
      const project = ferret.split('-').at(-1) ?? 'none';
      return { ended: false, ...(project === 'none' ? {} : { project }) };
    },
  });
  call = routeDispatcher(topicRoutes(topics));
});
afterAll(async () => await rig.dispose());

interface Item {
  readonly title: string;
  readonly box?: string;
  /** The name of its topic, where two share one. */
  readonly topic?: string;
  /** It asks nothing: a Got it. */
  readonly tells?: true;
  /** Other parts of the file. */
  readonly more?: object;
}
/** A made-up word per topic, so that no topic looks like another. */
let words = 0;
const nextWord = (): string => {
  words += 1;
  return `${String.fromCodePoint(97 + (words % 26))}${String.fromCodePoint(97 + Math.floor(words / 26))}rond`;
};
const post = async (who: object, item: Item, extra: object = {}, requestId = crypto.randomUUID()) =>
  await call({
    method: 'POST',
    path: '/v1/agendas',
    headers: { ...who, 'x-fy-request-id': requestId } as never,
    body: JSON.stringify({
      item: {
        newTopic: item.topic ?? `Corner ${nextWord()}`,
        title: item.title,
        type: item.tells === true ? 'got-it' : 'choice',
        overview: [
          {
            label: 'Context',
            text: item.box ?? 'It is open.',
          },
        ],
        now: `The shop was cleaned this week, and this came up. Nothing is bought yet, and two ways are open.\n\nPick the one that suits you.`,
        tabs: 'not-needed',
        ...(item.tells === true
          ? {}
          : {
              options: [
                { label: 'One', detail: 'The first way.' },
                { label: 'Two', detail: 'The second way.' },
              ],
              recommended: 'One',
              why: 'It is cheap.',
            }),
        after: 'I do it.',
        ...item.more,
      },
      ...extra,
    }),
  });

const add = async (who: object, item: Item, extra: object = {}, requestId = crypto.randomUUID()) => {
  const made = await post(who, item, extra, requestId);
  expect([item.title, made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([
    item.title,
    200,
    '',
  ]);
  return jsonBody(made) as { id: string; etag: string; topic: string; hint?: string };
};

const reply = async (id: string, said: object) => {
  const read = await topics.readAgenda(id as never, { existing: false });
  await topics.answerAgenda(
    'asks',
    id as never,
    { etag: read?.etag, reply: said } as never,
    { requestId: crypto.randomUUID(), by: 'host' } as never,
  );
};

describe('the answer to a new item', () => {
  test('names what the same ferret asks already: the like one first, then the newest, what the owner put off too', async () => {
    const who = agentIn('amber-bakery');
    const driver = await add(who, { title: 'Pay of the driver', box: 'Who brings the bread, and for how much?' });
    expect(driver.hint).toBeUndefined();
    const oven = await add(who, { title: 'Oven door', box: 'It does not shut.' });
    await reply(oven.id, { type: 'later' });
    await add(who, { title: 'Flour has come', tells: true });
    const van = await add(who, { title: 'Van and wheels', box: 'The driver waits, and nobody knows the pay.' });
    expect(van.hint?.split('\n')).toEqual([
      'You have asked the owner before and they have not answered yet (2), the likeliest first:',
      `${driver.id} «Pay of the driver»: "Who brings the bread, and for how much?"`,
      `${oven.id} «Oven door»: "It does not shut."`,
      expect.stringMatching(
        new RegExp(
          `^Does ${van.id} ask for the same decision again, in other words\\? Never ask twice: fy agenda merge ${van.id} --into <its number> --same --why "<reason>" \\(`,
          'u',
        ),
      ),
    ]);
  });

  test('two ferrets of one project that ask the very same are two items, and neither reads a word of the other', async () => {
    const same = { title: 'Paint for the back fence', box: 'Which colour do we take?', topic: 'The back fence' };
    const first = await add(agentIn('amber-shed'), same);
    const second = await add(agentIn('birch-shed'), same);
    expect(second.id).not.toBe(first.id);
    expect([first.hint, second.hint]).toEqual([undefined, undefined]);
    // The same again goes onto its own, and the answer names its own alone.
    const again = await add(agentIn('birch-shed'), same);
    expect(again.id).toBe(second.id);
    expect(again.hint).toContain(`^${second.id} asks this already`);
    expect(again.hint).not.toContain(`${first.id} `);
    // The same words about another subject may mean another thing: made, and told.
    const elsewhere = await add(agentIn('birch-shed'), { ...same, topic: 'The side gate' });
    expect(elsewhere.id).not.toBe(second.id);
    expect(elsewhere.hint).toContain(`${second.id} «${same.title}»`);
    expect(elsewhere.hint).not.toContain(`${first.id} `);
    // And its list names its own alone.
    const next = await add(agentIn('birch-shed'), { title: 'Lamp over the gate' });
    expect(next.hint).toContain(second.id);
    expect(next.hint).not.toContain(first.id);
    expect(next.hint).toContain('(2), the likeliest first');
  });

  /** The lines that name another item; the one on a topic that has this very name already is not of them. */
  const likeLines = (hint = ''): readonly string[] => hint.split('\n').filter(line => !line.startsWith('#T'));
  const PRICES = {
    title: 'The prices of the market are in',
    box: 'Apples cost 3 now.',
    topic: 'The market',
    tells: true,
  } as const;

  test('the same notice twice is one while it is open: the first id comes back, its words stand on a tab there, and Undo makes it two', async () => {
    const who = agentIn('amber-market');
    const first = await add(who, PRICES);
    const again = await add(who, PRICES);
    expect([again.id, (again as { existing?: true }).existing]).toEqual([first.id, true]);
    expect(again.hint).toContain(`^${first.id} says this already, word for word`);
    expect(again.hint).toContain('Another notice after all? fy agenda merge --undo A');
    expect(again.hint).not.toContain('asks this');
    const stands = async (id: string) => await rig.service().show(id as never);
    expect(await stands(first.id)).toMatchObject({ state: 'open', waiting: 'owner' });
    const gone = /merge --undo (A\d+)/u.exec(again.hint ?? '')?.[1] ?? '';
    expect((await stands(gone))?.state).toBe('archived');
    await topics.unjoinItem('amber-market', gone as never);
    expect([(await stands(gone))?.state, (await stands(first.id))?.state]).toEqual(['open', 'open']);
  });

  test('a notice that differs in one word, a tab or its links, or whose first one they pressed, is its own, and nothing is refused', async () => {
    const who = agentIn('birch-market');
    const first = await add(who, PRICES);
    const ids = [first.id];
    for (const more of [
      { after: 'I buy them.' },
      { tabs: [{ id: 'list', title: 'List', body: 'Apples 3, pears 4.' }] },
      { links: { tasks: ['F7'], artifacts: [] } },
    ]) {
      const other = await add(who, { ...PRICES, more });
      expect(ids).not.toContain(other.id);
      ids.push(other.id);
    }
    for (const id of ids) await reply(id, { type: 'got-it' });
    const after = await add(who, PRICES);
    expect(ids).not.toContain(after.id);
    expect(likeLines(after.hint)).toEqual([]);
  });

  test('a notice that looks like one they have not read names that one, once; another ferret’s, a question and one that is not alike are never named', async () => {
    const who = agentIn('cedar-market');
    await add(agentIn('dune-market'), PRICES);
    const asks = await add(who, { title: 'The prices of the market are in doubt' });
    const first = await add(who, PRICES);
    expect(first.hint).toBeUndefined();
    const like = await add(who, { ...PRICES, title: 'The new prices of the market are in', box: 'Apples cost 4 now.' });
    expect(like.id).not.toBe(first.id);
    expect(likeLines(like.hint)).toEqual([
      `${like.id} looks like your ^${first.id} «${PRICES.title}», which the owner has not read yet. If it tells the same: write what is new there (fy agenda show ${first.id} --yaml > f; edit f; fy agenda put ${first.id} --file f), then fy agenda dismiss ${like.id} --note "now in ^${first.id}"`,
    ]);
    expect((await add(who, { title: 'The roof was mended', tells: true })).hint).toBeUndefined();
    expect(like.hint).not.toContain(asks.id);
    const alone = await add(agentIn('elm-market'), { ...PRICES, title: 'The new prices of the market are in' });
    expect(alone.hint).toBeUndefined();
  });

  test('says nothing beside what only tells, after --new, to the owner, or of what was answered', async () => {
    const who = agentIn('amber-kiln');
    const pots = await add(who, { title: 'Pots with a crack' });
    expect((await add(who, { title: 'Clay was bought', tells: true })).hint).toBeUndefined();
    const glaze = await add(who, { title: 'Glaze in blue' }, { newItem: { reason: 'another thing' } });
    expect(glaze.hint).toBeUndefined();
    expect((await add(human, { title: 'Garden bench' })).hint).toBeUndefined();
    for (const { id } of [pots, glaze]) await reply(id, { type: 'choice', choice: 'one' });
    expect((await add(who, { title: 'Shelf for the jugs' })).hint).toBeUndefined();
  });

  test('names five at most, each on one short line, and counts the rest', async () => {
    const who = agentIn('amber-fair');
    for (let n = 0; n < 7; n += 1)
      await add(
        who,
        {
          title: `Stall ${nextWord()} ${nextWord()}`,
          box: 'Where does it stand, and who looks after it all day long, also in the rain?',
        },
        { newItem: { reason: 'fixture' } },
      );
    const { hint } = await add(who, { title: 'Music in the evening', box: 'Music in the evening' });
    const lines = hint?.split('\n') ?? [];
    expect(lines[0]).toContain('(7)');
    expect(lines).toHaveLength(1 + OWN_NAMED + 2);
    expect(lines[OWN_NAMED + 1]).toBe('and 2 more: fy agenda ls');
    for (const line of lines.slice(1, 1 + OWN_NAMED)) expect(line).toEndWith('…"');
    // One whose box only says its title again is named by the title alone.
    const next = await add(who, { title: 'Evening tea' });
    expect(next.hint).toContain('«Music in the evening»\n');
  });

  test('the item stands when the list cannot be read', async () => {
    await add(agentIn('amber-mill'), { title: 'Wheel of the mill' });
    listFails = true;
    const made = await add(agentIn('amber-mill'), { title: 'Sacks for the flour' }).finally(() => {
      listFails = false;
    });
    expect(made.id).toMatch(/^A\d+$/u);
    expect(made.hint).toBeUndefined();
  });

  test('however many it has open: the double of the oldest goes onto it, and the list counts them all', async () => {
    const who = agentIn('brim-weir');
    const first = await add(who, { title: 'Ropes for the ferry', topic: 'The ferry' });
    for (let n = 1; n <= 60; n += 1)
      await add(who, { title: `Plank ${String(n)} of the pier` }, { newItem: { reason: 'fixture' } });
    const other = await add(who, { title: 'Lamps along the quay' });
    expect(other.hint).toContain('(61), the likeliest first');
    const again = await add(who, { title: 'Ropes for the ferry', topic: 'The ferry' });
    // Its topic too: no second one with the same name.
    expect(again).toMatchObject({ id: first.id, existing: true, topic: first.topic });
  });

  test('reads its own by an index', async () => {
    const plan = await rig
      .db()
      .read<{ detail: string }>(`EXPLAIN QUERY PLAN ${OWN_OPEN_SQL.replace('?', "'x'").replace('?', '1')}`);
    expect(plan.ok ? plan.value.map(row => row.detail).join(' | ') : '').toContain('asks_raiser');
  });
});
