import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type OpenBeside, openBesideText } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { BESIDE_NAMED, OPEN_BESIDE_SQL } from '../../../../daemon/lib/topics/open-beside.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/** THE LIST IN THE ANSWER TO A NEW ITEM: what the other ferrets of the project have open. A ferret's name ends in its project; `-none` is in none. */
const NOW = () => new Date().toISOString();
const SECRET = 'swordfish-42';
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let maskFails = false;
let kindFails = false;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const store = rig.store();
  topics = new TopicsService({
    store: new Proxy(store, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return async (...args: readonly [{ readonly sql?: string }]) => {
          if (kindFails && key === 'rows' && args[0].sql?.startsWith('SELECT (NOT CASE') === true)
            throw new Error('the kind cannot be read');
          return await (value.apply(target, args) as Promise<unknown>);
        };
      },
    }),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
    mask: async texts => {
      if (maskFails) throw new Error('the vault is shut');
      return texts.map(text => text.replaceAll(SECRET, '[secret]'));
    },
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
  readonly said?: string;
  readonly more?: string;
  readonly on?: string;
  /** It asks nothing: a Got it. */
  readonly tells?: true;
  /** A to-do with these steps. */
  readonly steps?: readonly string[];
  /** A form with these fields to write in. */
  readonly fields?: readonly string[];
  readonly after?: string;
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
        ...(item.on === undefined ? { newTopic: `Corner ${nextWord()}` } : { topic: item.on }),
        title: item.title,
        type:
          item.fields !== undefined
            ? 'form'
            : item.steps === undefined
              ? item.tells === true
                ? 'got-it'
                : 'choice'
              : 'todo',
        overview: [
          {
            label: 'Context',
            text: item.box ?? 'It is open.',
            ...(item.more === undefined ? {} : { more: item.more }),
          },
        ],
        now: `${item.said === undefined ? '' : `> ${item.said}\n\n`}The shop was cleaned this week, and this came up. Nothing is bought yet, and two ways are open.\n\nPick the one that suits you.`,
        tabs: 'not-needed',
        ...(item.steps === undefined ? {} : { steps: item.steps.map((text, at) => ({ id: `s${String(at)}`, text })) }),
        ...(item.fields === undefined
          ? {}
          : { fields: item.fields.map((label, at) => ({ id: `f${String(at)}`, type: 'text', label })) }),
        ...(item.tells === true || item.steps !== undefined || item.fields !== undefined
          ? {}
          : {
              options: [
                { label: 'One', detail: 'The first way.' },
                { label: 'Two', detail: 'The second way.' },
              ],
              recommended: 'One',
              why: 'It is cheap.',
            }),
        after: item.after ?? 'I do it.',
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
  return jsonBody(made) as { id: string; etag: string; topic: string; beside?: OpenBeside };
};

describe('the answer to a new item', () => {
  test('names the open questions of the others of its project: the like one first, then the newest, with the owner’s words', async () => {
    const driver = await add(agentIn('amber-shop'), {
      title: 'Driver pay for deliveries',
      said: 'What should we pay a driver to bring fruit to customers? Look into it.',
    });
    expect(driver.beside).toBeUndefined();
    const roof = await add(agentIn('amber-shop'), { title: 'Roof over the bikes', more: 'The bikes get wet.' });
    const lamp = await add(agentIn('cedar-shop'), { title: 'Lamp in the cellar', box: 'It is dark there.' });
    await add(agentIn('dove-farm'), { title: 'Seeds for spring' });

    const mine = await add(agentIn('birch-shop'), {
      title: 'Fruit delivery driver cost',
      said: 'Home delivery of fruit: what would a driver cost us?',
    });
    expect(mine.beside).toEqual({
      count: 3,
      items: [
        {
          id: driver.id,
          from: 'amber-shop',
          title: 'Driver pay for deliveries',
          words: 'What should we pay a driver to bring fruit to customers? Lo…',
        },
        { id: lamp.id, from: 'cedar-shop', title: 'Lamp in the cellar', words: 'It is dark there.' },
        { id: roof.id, from: 'amber-shop', title: 'Roof over the bikes', words: 'The bikes get wet.' },
      ],
    });
  });

  test('says it after --new too, and nothing to the owner, to a ferret in no project, or when nothing else is open', async () => {
    await add(agentIn('amber-yard'), { title: 'Gate that squeaks' });
    expect((await add(agentIn('birch-yard'), { title: 'Water barrel' })).beside?.count).toBe(1);
    // A ferret that was refused for the very item it could join has no other way on than --new.
    expect(
      (await add(agentIn('birch-yard'), { title: 'Gate squeaks' }, { newItem: { reason: 'the same' } })).beside,
    ).toMatchObject({
      count: 1,
      items: [{ title: 'Gate that squeaks' }],
    });
    expect((await add(human, { title: 'Garden chairs' })).beside).toBeUndefined();
    expect((await add(agentIn('fern-none'), { title: 'Paint for the bench' })).beside).toBeUndefined();
    expect((await add(agentIn('elm-attic'), { title: 'Boxes on the stairs' })).beside).toBeUndefined();
  });

  test('a question stands beside questions alone, and one that only tells beside both', async () => {
    const told = await add(agentIn('amber-forge'), { title: 'Stones were turned', tells: true });
    const asked = await add(agentIn('birch-forge'), { title: 'Wheel in the brook' });
    expect(asked.beside).toBeUndefined();
    const ids = (made: { beside?: OpenBeside }) => made.beside?.items.map(each => each.id);
    expect(ids(await add(agentIn('cedar-forge'), { title: 'Flour sacks' }))).toEqual([asked.id]);
    expect(ids(await add(agentIn('cedar-forge'), { title: 'Sieve was mended', tells: true }))?.toSorted()).toEqual(
      [asked.id, told.id].toSorted(),
    );
  });

  test('a to-do of one step asks for something, though it is stored with a Got it', async () => {
    const key = await add(agentIn('amber-lock'), { title: 'Key into the box', steps: ['Put the key into the box'] });
    const next = await add(agentIn('birch-lock'), { title: 'Lid of the drum', steps: ['Close the lid'] });
    expect(next.beside?.items.map(each => each.id)).toEqual([key.id]);
    await add(agentIn('cedar-lock'), { title: 'Hinges were oiled', tells: true });
    const last = await add(agentIn('dove-lock'), { title: 'Bolt on the gate', steps: ['Shut the bolt'] });
    expect(last.beside?.items.map(each => each.id)).toEqual([next.id, key.id]);
  });

  test('names only what the join takes: none about money, and an item about money gets no list', async () => {
    await add(agentIn('amber-till'), { title: 'Awning in stripes', after: 'I pay 90 dollars for it.' });
    const lamp = await add(agentIn('amber-till'), { title: 'Lamp over the counter' });
    expect((await add(agentIn('birch-till'), { title: 'Bell at the door' })).beside).toMatchObject({
      count: 1,
      items: [{ id: lamp.id }],
    });
    expect(
      (await add(agentIn('cedar-till'), { title: 'Till with a drawer', after: 'I buy it for 300 dollars.' })).beside,
    ).toBeUndefined();
  });

  test('a refusal names the way to join only where the join takes theirs: no question to one that tells, not money', async () => {
    const stopped = async (yard: string, theirs: Omit<Item, 'title'>, mine: Omit<Item, 'title'>): Promise<string> => {
      const made = await add(agentIn(`amber-${yard}`), { ...theirs, title: 'Paint for the back fence' });
      const refused = await post(agentIn(`birch-${yard}`), { ...mine, title: 'Paint of the back fence' });
      expect(refused.status).toBe(400);
      const said = JSON.stringify(refused.body);
      expect(said).toContain(`^${made.id} «Paint for the back fence»`);
      return said.replaceAll(made.id, 'A0');
    };
    const way = '--same-as A0 --reason';
    expect(await stopped('shed', {}, {})).toContain(way);
    expect(await stopped('barn', { tells: true }, { tells: true })).toContain(way);
    const found = await stopped('nook', {}, { tells: true });
    expect(found).toContain(way);
    expect(found).toContain('Does what you found belong to that question');
    expect(await stopped('yard', { fields: ['Town', 'Hours'] }, { fields: ['hours'] })).toContain(way);
    expect(await stopped('gate', { fields: ['Hours'] }, { tells: true })).toContain(way);
    for (const [yard, theirs, mine] of [
      ['loft', { tells: true }, {}],
      ['vault', { after: 'I pay 90 dollars for it.' }, {}],
      // One press gives no hours, and a filled form no go ahead.
      ['porch', {}, { fields: ['Hours'] }],
      ['attic', { fields: ['Hours'] }, {}],
    ] as const) {
      const said = await stopped(yard, theirs, mine);
      expect(said).not.toContain(way);
      expect(said).toContain('you cannot rewrite it. Tell them');
    }
  });

  test('a refusal stays the refusal it was when nobody can say whether the two could be joined', async () => {
    await add(agentIn('amber-dock'), { title: 'Rope for the small boat' });
    kindFails = true;
    const refused = await post(agentIn('birch-dock'), { title: 'Rope of the small boat' }).finally(() => {
      kindFails = false;
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('you cannot rewrite it. Tell them');
  });

  test('names no form to a plain question and no plain question to a form: only one that asks for the same fields', async () => {
    await add(agentIn('amber-mill'), { title: 'Shelf by the window' });
    const hours = await add(agentIn('cedar-mill'), { title: 'When the shop opens', fields: ['Hours', 'Town'] });
    expect((await add(agentIn('birch-mill'), { title: 'Bell at the door', fields: ['hours'] })).beside).toMatchObject({
      count: 1,
      items: [{ id: hours.id }],
    });
    const seen = (await add(agentIn('dove-mill'), { title: 'Colour of the rug' })).beside;
    expect(seen?.items.map(each => each.title)).toEqual(['Shelf by the window']);
  });

  test('leaves out what the owner answered', async () => {
    const asked = await add(agentIn('amber-hall'), { title: 'Colour of the hall' });
    const read = await topics.readAgenda(asked.id as never, { existing: false });
    await topics.answerAgenda(
      'asks',
      asked.id as never,
      { etag: read?.etag, reply: { type: 'choice', choice: 'one' } } as never,
      { requestId: crypto.randomUUID(), by: 'host' } as never,
    );
    expect((await add(agentIn('birch-hall'), { title: 'Clock on the wall' })).beside).toBeUndefined();
  });

  test('other ferrets’ words are masked before they are cut, and stand on one line', async () => {
    const long = `The code of the safe is the old one, please change it: ${SECRET} and tell me`;
    await add(agentIn('amber-safe'), { title: 'Code of the safe', said: long });
    const [item] = (await add(agentIn('birch-safe'), { title: 'Keys for the shed' })).beside?.items ?? [];
    expect(item?.words).toBe('The code of the safe is the old one, please change it: [sec…');
    await add(agentIn('cedar-safe'), { title: 'Two lines', said: 'First line\n> \u2028second line' });
    const seen = (await add(agentIn('dove-safe'), { title: 'Hinges' })).beside?.items ?? [];
    expect(JSON.stringify(seen)).not.toContain('swordfish');
    expect(seen.map(each => each.words)).toContain('First line second line');
  });

  test('the item stands when the list cannot be made', async () => {
    await add(agentIn('amber-mill'), { title: 'Wheel of the mill' });
    maskFails = true;
    const made = await add(agentIn('birch-mill'), { title: 'Flour sacks' });
    maskFails = false;
    expect(made.id).toMatch(/^A\d+$/u);
    expect(made.beside).toBeUndefined();
  });

  test('names fifteen at most and counts the rest; the whole text stays short', async () => {
    for (let n = 0; n < 9; n += 1)
      for (const who of ['amber-port', 'cedar-port'])
        await add(
          agentIn(who),
          {
            title: `Boat ${String(n)} of ${who} needs a very long and careful look before the winter`,
            said: `Boat ${String(n)}: ${'please look at the ropes and the sails '.repeat(4)}`,
          },
          { newItem: { reason: 'fixture' } },
        );
    const mine = await add(agentIn('birch-port'), { title: 'Fuel for the ferry' });
    expect(mine.beside?.count).toBe(18);
    expect(mine.beside?.items).toHaveLength(BESIDE_NAMED);
    const printed = openBesideText(mine.id, mine.beside as OpenBeside);
    expect(printed).toContain('\nand 3 more\n');
    expect(printed).toStartWith('Open with the owner from other ferrets of your project (18), the likeliest first:\nA');
    expect(printed).toContain(
      `Would ONE answer of the owner settle yours and one of these? Then: fy agenda merge ${mine.id} --into <its number> --same --why "<reason>"`,
    );
    expect(openBesideText(mine.id, mine.beside as OpenBeside, true)).toContain(
      `Does what you found belong to one of these, so that the owner needs it to answer there, or reads both in one place? Then: fy agenda merge ${mine.id} --into <its number> --same --why`,
    );
    expect(openBesideText('A9', { ...(mine.beside as OpenBeside), more: true })).toContain('(18 or more)');
    console.log('LETTERS', printed.length);
    expect(printed.length).toBeLessThan(2_600);
  });

  test('reads the open items by an index', async () => {
    const plan = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${OPEN_BESIDE_SQL.replace('?', "'x'")}`);
    const steps = plan.ok ? plan.value.map(row => row.detail).join(' | ') : '';
    expect(steps).toContain('asks_sweep');
    expect(steps).not.toMatch(/SCAN a\b(?!.*USING)/u);
  });
});
