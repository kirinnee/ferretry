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

  test('reads its own by an index', async () => {
    const plan = await rig
      .db()
      .read<{ detail: string }>(`EXPLAIN QUERY PLAN ${OWN_OPEN_SQL.replace('?', "'x'").replace('?', '1')}`);
    expect(plan.ok ? plan.value.map(row => row.detail).join(' | ') : '').toContain('asks_raiser');
  });
});
