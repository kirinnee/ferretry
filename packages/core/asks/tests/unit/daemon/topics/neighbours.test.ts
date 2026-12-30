import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * WHAT A FERRET IS TOLD OF OTHER FERRETS: the open topics and items of the ferrets of ITS project, and of nobody else. Made-up ferrets: amber and
 * birch work in one project, cedar in another, dune and elm in none, the Warden started fern, and nobody can read who gale is.
 */
const FACTS: Record<string, { ended: boolean; project?: string; warden?: true }> = {
  'f-amber': { ended: false, project: 'orchard' },
  'f-birch': { ended: false, project: 'orchard' },
  'f-cedar': { ended: false, project: 'bakery' },
  'f-dune': { ended: false, project: 'unfiled' },
  'f-elm': { ended: true },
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
  test('a like topic is told of within the project, its words masked, and never across projects', async () => {
    const id = idOf(await topic('f-amber', `Garden fence posts ${SAVED}`));
    const refused = said(await topic('f-birch', 'Posts for the garden fences'));
    expect(refused).toContain(`#T${id.slice(1)} «Garden fence posts [secret]»`);
    expect(refused).toContain('and it is f-amber');
    expect(refused).toContain('fy send f-amber');
    expect(refused).not.toContain(SAVED);
    idOf(await topic('f-cedar', 'Posts for the garden fences'));
  });

  test('a like item is told of wherever it stands, within the project only', async () => {
    const amber = idOf(await topic('f-amber', 'Kitchen'));
    const birch = idOf(await topic('f-birch', 'Winter jobs'));
    const cedar = idOf(await topic('f-cedar', 'Bakery jobs'));
    const first = idOf(await item('f-amber', amber, 'The kitchen tap is leaking'));
    const refused = said(await item('f-birch', birch, 'Fix the leaking tap in the kitchen'));
    expect(refused).toContain(`^${first} «The kitchen tap is leaking»`);
    expect(refused).toContain('you cannot rewrite it. Tell them (fy send f-amber');
    idOf(await item('f-cedar', cedar, 'Fix the leaking tap in the kitchen'));
    // With the reason the same words go through, and the own one is then named before the other ferret's.
    const own = idOf(await item('f-birch', birch, 'Fix the leaking tap in the kitchen', 'this is the tap outside'));
    const both = said(await item('f-birch', birch, 'Leaking tap of the kitchen'));
    expect(both.indexOf(`1. ^${own} `)).toBeGreaterThan(-1);
    expect(both.indexOf(`2. ^${first} `)).toBeGreaterThan(both.indexOf(`1. ^${own} `));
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
    // The very same words are told of all the same.
    expect(said(await item('f-amber', shop, 'Merge the price page'))).toContain(`^${price} `);
    // The ferret's own on no topic counts as being on this one, so the closer look stays.
    const own = await loose('f-amber', 'Attic plan');
    expect(said(await item('f-amber', shop, 'Attic plan for the winter months'))).toContain(`^${own} `);
  });

  test('ferrets with no project are neighbours of each other, and of no ferret that has one', async () => {
    idOf(await topic('f-dune', 'Rain barrel lid'));
    expect(said(await topic('f-elm', 'Lid of the rain barrel'))).toContain('f-dune');
    idOf(await topic('f-birch', 'Lid of the rain barrel'));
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
    // Five of these, and the winter jobs and the lid of the rows above.
    expect(others?.count).toBe(7);
    expect(others).not.toHaveProperty('more');
    // Asked for the rows above already, and it never changes.
    expect(asked).not.toContain('f-birch');
    expect((await othersOf('f-cedar'))?.count).toBe(0);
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
    expect(own?.topics.length).toBe(3);
    expect(own).not.toHaveProperty('others');
  });
});
