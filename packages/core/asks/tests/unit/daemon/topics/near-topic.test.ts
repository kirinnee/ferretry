import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { OTHER_ITEMS_SQL, OTHER_TOPICS_SQL, OWN_TOPICS_SQL } from '../../../../daemon/lib/topics/topic-writes.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

/** Every ferret here works in one project. */
const oneProject = async () => ({ ended: false, project: 'orchard' });

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  call = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: NOW },
        publish: { changed: () => undefined },
        activity: idle,
        ferretFacts: oneProject,
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

const create = async (who: object, title: string, body: Record<string, unknown> = {}) =>
  await call({
    method: 'POST',
    path: '/v1/topics',
    headers: who as never,
    body: JSON.stringify({ topic: { title, premise: 'Why it exists.', tabs: [] }, ...body }),
  });

describe('a ferret’s new topic that repeats one of its own open topics', () => {
  test('is refused with the command that rewrites it; --new --reason passes', async () => {
    const first = await create(agentIn('f-near-1'), 'Release five checklist');
    expect(first.status).toBe(200);
    const id = (jsonBody(first) as { id: string }).id;
    const again = await create(agentIn('f-near-1'), 'The release five checklist');
    expect(again.status).toBe(400);
    // Named as fy takes a topic: `T12`, never the number it is kept under.
    const word = `T${id.slice(1)}`;
    expect(JSON.stringify(again.body)).toContain(`This looks like #${word} `);
    expect(JSON.stringify(again.body)).toContain(
      `fy topic show ${word} --yaml > f; edit f; fy topic put ${word} --file f`,
    );
    expect(
      (await create(agentIn('f-near-1'), 'The release five checklist', { newItem: { reason: 'for Asia' } })).status,
    ).toBe(200);
  });

  test('a different title and the owner are never refused', async () => {
    await create(agentIn('f-near-2'), 'Pricing page copy');
    expect((await create(agentIn('f-near-2'), 'Signing key rotation')).status).toBe(200);
    expect((await create(human, 'Pricing page copy')).status).toBe(200);
  });

  test('another ferret’s open topic is named with its ferret, and the own items may stand on it: never a command the daemon would refuse', async () => {
    const made = await create(agentIn('f-near-4'), 'Garden fence posts');
    const word = `T${(jsonBody(made) as { id: string }).id.slice(1)}`;
    const again = await create(agentIn('f-near-5'), 'Posts for the garden fences');
    expect(again.status).toBe(400);
    const said = JSON.stringify(again.body);
    expect(said).toContain(`#${word} `);
    expect(said).toContain('fy send f-near-4');
    expect(said).toContain(`your items may stand on it: \`topic: ${word}\``);
    expect(said).not.toContain('topic put');
    const other = { newItem: { reason: 'this is the fence of the field' } };
    expect((await create(agentIn('f-near-5'), 'Posts for the garden fences', other)).status).toBe(200);
    // Two now: the own one first, then the other ferret's.
    const third = JSON.stringify((await create(agentIn('f-near-5'), 'The garden fence posts')).body);
    expect(third.indexOf('(yours, open)')).toBeGreaterThan(0);
    expect(third.indexOf("(f-near-4's, open)")).toBeGreaterThan(third.indexOf('(yours, open)'));
  });
});

describe('what a new topic is compared with is read by an index', () => {
  test('the own topics by their raiser, the other ferrets’ newest by the index of topics: no scan, no sort', async () => {
    const plan = async (sql: string): Promise<string> => {
      const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ['f-near-1']);
      if (!answered.ok) throw new Error('the plan was not read');
      return answered.value.map(row => row.detail).join('\n');
    };
    const own = await plan(OWN_TOPICS_SQL);
    expect(own).toContain('SEARCH asks USING INDEX asks_raiser');
    const others = await plan(OTHER_TOPICS_SQL);
    expect(others).toContain('SEARCH asks USING INDEX asks_topics');
    const items = await plan(OTHER_ITEMS_SQL);
    expect(items).toContain('SEARCH a USING INDEX asks_sweep (state=? AND closed_at=?)');
    expect(own + others + items).not.toMatch(/SCAN|TEMP B-TREE/u);
  });
});

describe('while a ferret’s topics or its agenda are off, nothing is compared', () => {
  const PLACES = { topics: false, agenda: false };
  const read: string[] = [];
  const add = async (path: string, body: object) => {
    read.length = 0;
    const store = rig.store();
    const watched = new Proxy(store, {
      get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== 'function') return value;
        return key === 'rows'
          ? async (statement: { sql: string }) => {
              read.push(statement.sql);
              return await target.rows(statement as never);
            }
          : value.bind(target);
      },
    });
    const service = new TopicsService({
      store: watched,
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: idle,
      ferretFacts: oneProject,
    });
    const on = (place: 'topics' | 'agenda') => async () => PLACES[place];
    return await routeDispatcher(topicRoutes(service, undefined, true, undefined, on('agenda'), on('topics')))({
      method: 'POST',
      path,
      headers: agentIn('f-near-9') as never,
      body: JSON.stringify(body),
    });
  };
  const compared = (): boolean => read.some(sql => sql === OTHER_TOPICS_SQL || sql.includes('LIMIT 50'));
  const topic = { topic: { title: 'Orchard gate hinges', premise: 'Why it exists.', tabs: [] } };
  const item = {
    item: {
      newTopic: 'Orchard gate hinges',
      title: 'Oil for the hinges',
      type: 'got-it',
      overview: [{ label: 'Context', text: 'The gate of the orchard squeaks.' }],
      now: 'Oiled.',
      tabs: 'not-needed',
      after: 'Nothing more.',
    },
  };

  test('topics off: a topic is refused unread, an item makes none and looks at no topic', async () => {
    expect((await create(agentIn('f-near-8'), 'Hinges of the orchard gate')).status).toBe(200);
    Object.assign(PLACES, { topics: false, agenda: true });
    expect((await add('/v1/topics', topic)).status).toBe(409);
    expect(compared()).toBe(false);
    expect((await add('/v1/agendas', item)).status).toBe(200);
    expect(read).not.toContain(OTHER_TOPICS_SQL);
    PLACES.topics = true;
    expect((await add('/v1/topics', topic)).status).toBe(400);
    expect(read).toContain(OTHER_TOPICS_SQL);
  });

  test('agenda off: an item is refused unread', async () => {
    Object.assign(PLACES, { topics: true, agenda: false });
    expect((await add('/v1/agendas', item)).status).toBe(409);
    expect(compared()).toBe(false);
  });
});
