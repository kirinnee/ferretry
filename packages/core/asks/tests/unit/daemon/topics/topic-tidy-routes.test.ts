/**
 * THE ROUTES AND THE REFUSALS OF A LEAD'S TIDY-UP, through the real route table over a real `asks.sqlite`: `GET /v1/tidy` (all, one topic, a bad
 * number, a bad limit), the door of the delete, the delete that is refused while something joined into it can still be taken back, the delete that
 * finds the topic changed, and a fact in the store that is no fact. Made-up names only.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AskId } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { tidyFact, writeTidy } from '../../../../daemon/lib/topics/tidy.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

let rig: AsksRig;
let topics: TopicsService;
let routes: ReturnType<typeof routeDispatcher>;
let tick = 0;
const clock = {
  now: () =>
    `2026-12-29T09:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}.000Z`,
};
const sign = (): string => `n${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
const NAMES: Record<string, string> = { zeus: 'Zeus' };
const service = (store = rig.store()) =>
  new TopicsService({
    store,
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
    isHelper: async () => false,
    isLeadOf: async () => false,
    nameOf: async ferret => NAMES[ferret],
    ferretFacts: async () => ({ ended: false, project: 'garden' }),
  });
beforeAll(async () => {
  rig = await asksRig();
  topics = service();
  routes = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const made = async (by: string): Promise<AskId> => {
  tick += 1;
  const own = `${sign()} ${sign()} ${sign()}`;
  return (
    await topics.createTopic(
      'asks',
      { topic: { title: own, premise: `About ${own}`, tabs: [] } },
      { requestId: crypto.randomUUID(), by },
    )
  ).id;
};
const numberOf = (id: AskId): number => Number(id.slice(1));
const stateOf = async (id: AskId): Promise<string> => (await rig.store().ask(numberOf(id)))?.state ?? 'gone';
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const tidy = async (query: readonly (readonly [string, string])[] = []) =>
  await routes({ method: 'GET', path: '/v1/tidy', headers: human, query });
const post = async (path: string, who: typeof human, body?: unknown) =>
  await routes({
    method: 'POST',
    path,
    headers: who,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('GET /v1/tidy', () => {
  test('it lists what a lead did, one topic by its number, and refuses a bad number or limit in one sentence', async () => {
    const closed = await made('zeus');
    const deleted = await made('zeus');
    tick += 1;
    expect((await post(`/v1/topics/${closed}/close`, agentIn('zeus'), { why: 'all done' })).status).toBe(200);
    expect((await post(`/v1/topics/${deleted}/delete`, agentIn('zeus'), { why: 'a wrong start' })).status).toBe(200);

    const all = jsonBody(await tidy()) as {
      lines: { ask: string; kind: string; byName: string; why: string; live: boolean }[];
    };
    expect(all.lines.find(line => line.ask === closed)).toMatchObject({
      kind: 'closed',
      byName: 'Zeus',
      why: 'all done',
      live: true,
    });
    expect(all.lines.find(line => line.ask === deleted)).toMatchObject({ kind: 'deleted', why: 'a wrong start' });

    const one = jsonBody(await tidy([['ask', closed]])) as { lines: { ask: string }[] };
    expect(one.lines.map(line => line.ask)).toEqual([closed]);
    const none = jsonBody(await tidy([['ask', await made('zeus')]])) as { lines: unknown[] };
    expect(none.lines).toEqual([]);

    const few = jsonBody(await tidy([['limit', '1']])) as { lines: unknown[] };
    expect(few.lines).toHaveLength(1);

    for (const bad of [
      ['ask', 'A12x'],
      ['limit', 'many'],
      ['limit', '0'],
    ] as const) {
      const answer = await tidy([bad]);
      expect(answer.status, bad.join('=')).toBe(400);
      expect(jsonBody(answer).error).toContain(`"${bad[1]}" is not`);
    }
  });
});

describe('the door of the delete', () => {
  test('the owner and a lead pass through it, and it says what it did', async () => {
    const mine = await made('zeus');
    const owners = await made('host');
    tick += 1;
    const lead = await post(`/v1/topics/${mine}/delete`, agentIn('zeus'), { why: 'a wrong start' });
    expect(lead.status).toBe(200);
    expect(jsonBody(lead)).toEqual({ deleted: true });
    const owner = await post(`/v1/topics/${owners}/delete`, human, {});
    expect(owner.status).toBe(200);
    expect(await stateOf(mine)).toBe('archived');
    expect(await stateOf(owners)).toBe('archived');
  });
});

describe('a delete that cannot go on', () => {
  test('something joined into the topic that can still be taken back: the sentence says so and the topic still stands', async () => {
    const target = await made('zeus');
    const source = await made('zeus');
    tick += 1;
    await topics.closeTopic('host', source, undefined);
    // By hand: a standing fact of a join of `source` into `target`, as the joining writes it (the joining itself is a later round's).
    const row = await rig.store().ask(numberOf(source));
    if (row === undefined) throw new Error('no source');
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [
        writeTidy(
          row.id,
          tidyFact({
            kind: 'joined',
            what: 'topic',
            by: 'zeus',
            byName: 'Zeus',
            at: clock.now(),
            v: row.version,
            into: target,
          }),
        ),
      ],
      changes: [],
    });
    const said = await refusal(topics.deleteTopic('zeus', target, 'tidy'));
    expect(said).toContain('something joined into it that can still be taken back');
    expect(await stateOf(target)).toBe('open');
  });

  test('a topic that changed while it was deleted: the sentence says read it again and the topic still stands', async () => {
    const topic = await made('zeus');
    tick += 1;
    const inner = rig.store();
    let armed = true;
    const racing = service(
      new Proxy(inner, {
        get: (target, key) =>
          key === 'commit'
            ? async (mutation: Parameters<typeof inner.commit>[0]) => {
                if (armed) {
                  armed = false;
                  // Somebody else moves the topic's version just before this commit lands.
                  await target.commit({
                    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
                    statements: [
                      { sql: 'UPDATE asks SET version = version + 1 WHERE id = ?', params: [numberOf(topic)] },
                    ],
                    changes: [],
                  });
                }
                return await target.commit(mutation);
              }
            : Reflect.get(target, key),
      }),
    );
    expect(await refusal(racing.deleteTopic('zeus', topic, 'tidy'))).toContain(
      'changed while it was deleted: read it again',
    );
    expect(await stateOf(topic)).toBe('open');
  });
});

describe('a fact in the store that is no fact', () => {
  test('it is no line and no hiding, and it breaks no list', async () => {
    const topic = await made('zeus');
    tick += 1;
    await topics.closeTopic('host', topic, undefined);
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [
        {
          sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy', 'this is not a fact')
                 WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
          params: [numberOf(topic), numberOf(topic)],
        },
      ],
      changes: [],
    });
    const lines = (jsonBody(await tidy()) as { lines: { ask: string }[] }).lines;
    expect(lines.some(line => line.ask === topic)).toBe(false);
    expect((await topics.topics('host', { state: ['archived'] })).rows.some(row => row.id === topic)).toBe(true);
  });
});

describe('the doors of a join', () => {
  test('the owner joins a topic into another and takes it back through the two addresses; a body that names no topic is refused', async () => {
    const into = await made('zeus');
    const from = await made('zeus');
    tick += 1;
    const joined = await post(`/v1/topics/${into}/merge`, human, { from: [from], why: 'one plan' });
    expect(joined.status).toBe(200);
    expect(jsonBody(joined)).toMatchObject({ into, joined: [from], already: [] });
    expect(await stateOf(from)).toBe('archived');
    expect((await post(`/v1/topics/${into}/merge`, human, { from: [] })).status).toBe(400);
    tick += 1;
    const back = await post(`/v1/topics/${from}/unmerge`, human);
    expect(back.status).toBe(200);
    expect(jsonBody(back)).toMatchObject({ undone: true, topic: from });
    expect(await stateOf(from)).toBe('open');
  });
});
