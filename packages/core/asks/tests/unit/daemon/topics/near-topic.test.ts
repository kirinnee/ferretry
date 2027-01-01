import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { OWN_TOPICS_SQL } from '../../../../daemon/lib/topics/topic-writes.ts';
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

/** What a write says under what it did. */
const hintOf = (response: Awaited<ReturnType<typeof create>>): string =>
  String((jsonBody(response) as { hint?: string }).hint ?? '');

describe('a ferret’s new topic that repeats one of its own open topics', () => {
  test('word for word it is that topic, and the answer says how to write on it; one that only looks like it is made and told; --new makes another', async () => {
    const first = await create(agentIn('f-near-1'), 'Release five checklist');
    expect(first.status).toBe(200);
    const id = (jsonBody(first) as { id: string }).id;
    // Named as fy takes a topic: `T12`, never the number it is kept under.
    const word = `T${id.slice(1)}`;
    const same = await create(agentIn('f-near-1'), 'Release five checklist');
    expect([same.status, jsonBody(same)]).toMatchObject([200, { id, existing: true }]);
    expect(hintOf(same)).toContain(`#${word} has this very name and first line and is open, so no second one was made`);
    expect(hintOf(same)).toContain('nothing of this file was written');
    expect(hintOf(same)).toContain(`fy topic put ${id} --file f`);
    const like = await create(agentIn('f-near-1'), 'The release five checklist');
    expect(like.status).toBe(200);
    expect((jsonBody(like) as { id: string }).id).not.toBe(id);
    expect(hintOf(like)).toContain(`#${word} «Release five checklist» of yours looks like it`);
    const another = await create(agentIn('f-near-1'), 'Release five checklist', { newItem: { reason: 'for Asia' } });
    expect([another.status, hintOf(another)]).toEqual([200, '']);
    expect((jsonBody(another) as { id: string }).id).not.toBe(id);
  });

  test('two equal ones at once make ONE topic', async () => {
    const made = await Promise.all(
      [1, 2, 3].map(async () => await create(agentIn('f-near-2'), 'Gate of the lower field')),
    );
    expect(new Set(made.map(each => (jsonBody(each) as { id: string }).id)).size).toBe(1);
  });

  test('a different title and the owner are never refused', async () => {
    await create(agentIn('f-near-2'), 'Pricing page copy');
    expect((await create(agentIn('f-near-2'), 'Signing key rotation')).status).toBe(200);
    expect((await create(human, 'Pricing page copy')).status).toBe(200);
  });

  test('another ferret’s like topic is never named: both are made, and each is told of its own alone', async () => {
    const theirs = await create(agentIn('f-near-4'), 'Garden fence posts');
    const mine = await create(agentIn('f-near-5'), 'Posts for the garden fences');
    expect([theirs, mine].map(made => [made.status, hintOf(made)])).toEqual([
      [200, ''],
      [200, ''],
    ]);
    const word = (made: typeof mine) => `#T${(jsonBody(made) as { id: string }).id.slice(1)} `;
    const third = await create(agentIn('f-near-5'), 'The garden fence posts');
    expect(third.status).toBe(200);
    expect(hintOf(third)).toContain(word(mine));
    expect(hintOf(third)).not.toContain(word(theirs));
  });
});

describe('the open topics are read by an index', () => {
  test('the own topics by their raiser: no scan, no sort', async () => {
    const plan = async (sql: string): Promise<string> => {
      const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ['f-near-1']);
      if (!answered.ok) throw new Error('the plan was not read');
      return answered.value.map(row => row.detail).join('\n');
    };
    const own = await plan(OWN_TOPICS_SQL);
    expect(own).toContain('SEARCH asks USING INDEX asks_raiser');
    expect(own).not.toMatch(/SCAN|TEMP B-TREE/u);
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
  /** The look at the own items alone orders so. */
  const items = (): boolean => read.some(sql => sql.includes("ORDER BY a.state = 'open' DESC"));
  const compared = (): boolean => read.includes(OWN_TOPICS_SQL) || items();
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
    expect((await create(agentIn('f-near-9'), 'Hinges of the orchard gate')).status).toBe(200);
    Object.assign(PLACES, { topics: false, agenda: true });
    expect((await add('/v1/topics', topic)).status).toBe(409);
    expect(compared()).toBe(false);
    expect((await add('/v1/agendas', item)).status).toBe(200);
    expect(read).not.toContain(OWN_TOPICS_SQL);
    expect(items()).toBe(true);
    PLACES.topics = true;
    expect(hintOf(await add('/v1/topics', topic))).toContain('«Hinges of the orchard gate» of yours looks like it');
    expect(read).toContain(OWN_TOPICS_SQL);
  });

  test('agenda off: an item is refused unread', async () => {
    Object.assign(PLACES, { topics: true, agenda: false });
    expect((await add('/v1/agendas', item)).status).toBe(409);
    expect(compared()).toBe(false);
  });
});
