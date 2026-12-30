import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * WHAT A FERRET IS TOLD OF OTHER FERRETS: the open topics and items of the ferrets of ITS project, and of nobody else. Made-up ferrets: amber and
 * birch work in one project, cedar in another, moss and nell in none, the Warden started fern, and nobody can read who gale is.
 */
const FACTS: Record<string, { ended: boolean; project?: string; parent?: string; warden?: true }> = {
  'f-amber': { ended: false, project: 'orchard' },
  'f-birch': { ended: false, project: 'orchard' },
  'f-cedar': { ended: false, project: 'bakery' },
  'f-moss': { ended: false, project: 'unfiled' },
  'f-nell': { ended: false },
  'f-hazel': { ended: false, project: 'orchard' },
  'f-fern': { ended: false, project: 'orchard', warden: true },
};
const SAVED = 'plum pudding';
const NOW = () => new Date().toISOString();

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let asked: string[] = [];

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    mask: async texts => texts.map(text => text.replaceAll(SAVED, '[secret]')),
    ferretFacts: async ferret => {
      asked.push(ferret);
      return FACTS[ferret];
    },
    isHelper: async ferret => ferret === 'f-hazel',
  });
  call = routeDispatcher(topicRoutes(topics));
});
afterAll(async () => await rig.dispose());

const send = async (who: string, path: string, body: object) =>
  await call({ method: 'POST', path, headers: agentIn(who) as never, body: JSON.stringify(body) });
const topic = async (who: string, title: string, reason?: string) =>
  await send(who, '/v1/topics', {
    topic: { title, premise: `About it, ${SAVED}.`, tabs: [] },
    ...(reason === undefined ? {} : { newItem: { reason } }),
  });
const item = async (who: string, on: string, title: string, reason?: string) =>
  await send(who, '/v1/agendas', {
    item: {
      topic: on,
      title,
      type: 'got-it',
      overview: [{ label: 'Context', text: 'Something about the place.' }],
      now: 'It is measured.',
      tabs: 'not-needed',
      after: 'Nothing more.',
    },
    ...(reason === undefined ? {} : { newItem: { reason } }),
  });
const idOf = (made: Awaited<ReturnType<typeof send>>): string => {
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};
const said = (made: Awaited<ReturnType<typeof send>>): string => {
  expect(made.status).toBe(400);
  return JSON.stringify(made.body);
};
const othersOf = async (ferret: string) => (await topics.ownTopics(ferret))?.others;

describe('the other ferrets of one project', () => {
  test('a like topic and a like item of another ferret are made with no word of theirs; a double of its own is still stopped', async () => {
    const kitchen = idOf(await topic('f-amber', `Garden fence posts ${SAVED}`));
    const jobs = idOf(await topic('f-birch', 'Posts for the garden fences'));
    const first = idOf(await item('f-amber', kitchen, 'The kitchen tap is leaking'));
    const own = idOf(await item('f-birch', jobs, 'The kitchen tap is leaking'));
    // On the very topic of the other one neither.
    const beside = idOf(await item('f-birch', kitchen, 'The attic window rattles'));
    idOf(await item('f-amber', kitchen, 'The attic window rattles'));
    const again = said(await item('f-birch', kitchen, 'Fix the leaking tap in the kitchen'));
    expect(again).toContain(`^${own} «The kitchen tap is leaking»`);
    expect(again).not.toContain(first);
    const topicAgain = said(await topic('f-birch', 'Garden fence and its posts'));
    expect(topicAgain).toContain(`#T${jobs.slice(1)} «Posts for the garden fences»`);
    expect(topicAgain).not.toContain(`#T${kitchen.slice(1)}`);
    expect(beside).not.toBe(own);
  });

  test('the title of an item is masked wherever a topic lists it: the topic, its items, the page of its lead', async () => {
    const shelf = idOf(await topic('f-amber', 'Shelf in the cellar room'));
    const theirs = idOf(await item('f-birch', shelf, `Recipe for ${SAVED} on the shelf`));
    const own = idOf(await item('f-amber', shelf, `Jar labels, ${SAVED} first`, 'fixture'));
    const wanted = [
      { id: own, title: 'Jar labels, [secret] first' },
      { id: theirs, title: 'Recipe for [secret] on the shelf' },
    ];
    const titles = (rows: readonly { readonly id: string; readonly title: string }[] | undefined) =>
      rows?.map(({ id, title }) => ({ id, title }));
    for (const who of ['f-amber', 'f-birch', 'f-cedar']) {
      const shown = await call({ method: 'GET', path: `/v1/topics/${shelf}`, headers: agentIn(who) as never });
      expect(titles((jsonBody(shown) as { agendas: never }).agendas)).toEqual(wanted);
      const items = await call({
        method: 'GET',
        path: '/v1/agendas',
        query: [['topic', shelf]],
        headers: agentIn(who) as never,
      });
      expect(titles((jsonBody(items) as { agendas: never }).agendas)).toEqual(wanted);
    }
    const page = (await topics.ownTopics('f-amber'))?.topics.find(each => each.id === shelf);
    expect(titles(page?.agendas)).toEqual(wanted);
  });

  test('an item of another ferret that stands on no topic is not taken as one on mine', async () => {
    let made = 0;
    const loose = async (who: string, title: string): Promise<string> => {
      const rest = {
        title,
        type: 'got-it',
        overview: [{ label: 'Context', text: 'One thing about the shop.' }],
        now: 'It is written down.',
        tabs: 'not-needed',
        after: 'Nothing more.',
      };
      made += 1;
      const options = { near: true, topicsOff: true as const };
      const written = { item: rest, newItem: { reason: 'fixture' } } as never;
      return (await topics.createItem('asks', written, { requestId: `loose-${String(made)}`, by: who }, options)).id;
    };
    const shop = idOf(await topic('f-amber', 'Shop papers'));
    const price = await loose('f-birch', 'Merge the price page');
    await loose('f-birch', 'Garden plan');
    // One title inside the other is the same thing only among those on one topic: these are two questions.
    idOf(await item('f-amber', shop, 'Garden plan for the second house'));
    // Nor are the very same words.
    expect(idOf(await item('f-amber', shop, 'Merge the price page'))).not.toBe(price);
  });

  test('a ferret with no project has no neighbours: no title, and no item on another’s topic', async () => {
    const lid = idOf(await topic('f-moss', 'Rain barrel lid'));
    idOf(await topic('f-nell', 'Lid of the rain barrel'));
    idOf(await topic('f-birch', 'Lid of the rain barrel'));
    for (const who of ['f-moss', 'f-nell']) expect((await othersOf(who))?.count).toBe(0);
    expect((await item('f-nell', lid, 'Hinge of the barrel lid')).status).toBe(403);
  });

  test('a ferret the Warden started, and one nobody can read, are never told of', async () => {
    idOf(await topic('f-fern', 'Loose stair rail'));
    idOf(await topic('f-gale', 'Loose stair rail'));
    expect(JSON.stringify(await othersOf('f-amber'))).not.toContain('rail');
    expect((await othersOf('f-fern'))?.count).toBe(0);
    expect((await othersOf('f-gale'))?.count).toBe(0);
  });

  test('the page gets how many are open and the newest five titles, masked; who works where is asked once', async () => {
    for (const title of ['Mill wheel', 'Bee hives', 'Orchard map', 'Cider press', `Ladder ${SAVED}`])
      idOf(await topic('f-birch', title, 'fixture'));
    asked = [];
    const others = await othersOf('f-amber');
    expect(others?.topics.map(each => each.title)).toEqual([
      'Ladder [secret]',
      'Cider press',
      'Orchard map',
      'Bee hives',
      'Mill wheel',
    ]);
    // Five of these, and the posts and the lid of the rows above.
    expect(others?.count).toBe(7);
    expect(others).not.toHaveProperty('more');
    // Asked for the rows above already, and it never changes.
    expect(asked).not.toContain('f-birch');
    expect((await othersOf('f-cedar'))?.count).toBe(0);
  });

  test('an item of a neighbour stands on the topic, is its own, and is no turn of the topic’s lead', async () => {
    const shop = idOf(await topic('f-amber', 'Second shop'));
    const question = {
      topic: shop,
      title: 'Which till do we take?',
      type: 'choice',
      overview: [{ label: 'Context', text: 'The second shop opens in May and has no till.' }],
      now: 'The second shop opens in May, and it has no till yet. We looked at three of them last week, and one was too dear. Two are left, and the shop keeps both for us until Friday.\n\nPick one of the two, then I order it.',
      tabs: 'not-needed',
      options: [{ label: 'Small' }, { label: 'Large' }],
      recommended: 'Small',
      why: 'It is enough.',
      after: 'I order it.',
    };
    const made = await send('f-birch', '/v1/agendas', { item: question });
    const till = idOf(made);
    expect((jsonBody(made) as { topic: string }).topic).toBe(shop);
    const onIt = async () => (await topics.readTopic(shop as never, { existing: false }))?.agendas;
    expect(await onIt()).toEqual([expect.objectContaining({ id: till, state: 'open', from: 'f-birch' })]);
    // Its maker finds it, though no topic of its own holds it; the lead's own list has nothing of it.
    expect(await topics.ownAgendas('f-birch')).toContainEqual(
      expect.objectContaining({ id: till, topic: shop, onTheirs: true, state: 'open' }),
    );
    expect((await topics.ownAgendas('f-amber')).map(each => each.id)).not.toContain(till);

    // The owner's answer wakes the ferret that asked, and nobody else.
    const { etag } = (await topics.readAgenda(till as never, { existing: false })) as { etag: string };
    const answered = await call({
      method: 'POST',
      path: `/v1/agendas/${till}/answer`,
      headers: human as never,
      body: JSON.stringify({ etag, reply: { type: 'choice', choice: 'small' } }),
    });
    expect([answered.status, answered.status === 200 ? '' : answered.body]).toEqual([200, '']);
    const queued = await rig
      .db()
      .read<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver' LIMIT 50");
    const told = (queued.ok ? queued.value : []).map(row => row.payload).filter(payload => payload.includes(till));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('f-birch');
    expect(told[0]).not.toContain('f-amber');
    expect(await topics.ownAgendas('f-birch')).toContainEqual(expect.objectContaining({ id: till, state: 'answered' }));
    expect((await onIt())?.[0]).toMatchObject({ id: till, state: 'answered', from: 'f-birch' });
  });

  test('the text of the topic stays its lead’s, and so does every item that stands on it', async () => {
    const shop = idOf(await topic('f-amber', 'Paint for the barn'));
    const own = idOf(await item('f-amber', shop, 'Colour of the barn'));
    idOf(await item('f-birch', shop, 'Ladders and scaffold', 'fixture'));
    const put = async (path: string, body: object) =>
      (await call({ method: 'PUT', path, headers: agentIn('f-birch') as never, body: JSON.stringify(body) })).status;
    const topicEtag = (await topics.readTopic(shop as never, { existing: false }))?.etag;
    expect(
      await put(`/v1/topics/${shop}`, { etag: topicEtag, topic: { title: 'Mine now', premise: 'P', tabs: [] } }),
    ).toBe(403);
    const before = await topics.readAgenda(own as never, { existing: false });
    expect(before).toMatchObject({ state: 'open', waiting: 'owner' });
    expect(before?.etag).toBe(`${own}.v1`);
  });

  test('no item goes on a topic of another project, of the Warden’s ferret, of a plugin, on one put away, or from a sub-ferret', async () => {
    const shop = idOf(await topic('f-amber', 'Autumn market'));
    const otherProject =
      'is no topic of a ferret of your project, so your item cannot stand on it: name one of your project';
    const noProject = "is another ferret's topic, and you work in no project this machine knows of";
    const refusedOn = async (who: string, on: string, why = 'is neither the owner nor the lead of'): Promise<void> => {
      const made = await item(who, on, `A thing of ${who} on ${on}`, 'fixture');
      expect([who, made.status, JSON.stringify(made.body)]).toEqual([who, 403, expect.stringContaining(why)]);
    };
    // Of another project; of none, the Warden's, and one nobody can read: the sentence says so and names the way.
    for (const [who, why] of [
      ['f-cedar', otherProject],
      ['f-nell', noProject],
      ['f-fern', noProject],
      ['f-gale', noProject],
    ] as const) {
      await refusedOn(who, shop, `#T${shop.slice(1)} ${why}`);
      await refusedOn(who, shop, 'newTopic: ');
    }
    await refusedOn('f-hazel', shop);
    const wardens = idOf(await topic('f-fern', 'Night watch'));
    await refusedOn('f-birch', wardens, otherProject);
    const plugins = await topics.createTopic(
      'asks',
      { topic: { title: 'Approvals', premise: 'P', context: '', tabs: [] }, urgency: 1 } as never,
      { requestId: 'plugin-topic', by: 'f-amber' } as never,
      'board.standing:orchard',
    );
    await refusedOn('f-birch', plugins.id);
    const away = idOf(await topic('f-amber', 'Old greenhouse'));
    expect(await topics.closeTopic('f-amber', away as never, 'it is gone')).toEqual({ closed: true });
    expect((await topics.readTopic(away as never, { existing: false }))?.state).toBe('archived');
    await refusedOn('f-birch', away);
  });

  test('a look that fails takes nothing of the ferret’s own page with it', async () => {
    const store = new Proxy(rig.store(), {
      get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== 'function') return value;
        return key === 'rows'
          ? async (statement: { sql: string }) => {
              if (statement.sql.includes('raiser <> ?')) throw new Error('busy');
              return await target.rows(statement as never);
            }
          : value.bind(target);
      },
    });
    const own = await new TopicsService({
      store,
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: () => 'unavailable',
      ferretFacts: async ferret => FACTS[ferret],
    }).ownTopics('f-amber');
    expect(own?.topics.map(each => each.topic.title)).toContain('Shop papers');
    expect(own).not.toHaveProperty('others');
  });
});
