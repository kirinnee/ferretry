/**
 * CLOSING A TOPIC, the five wakers (castiel): a topic the OWNER closed stays shut whoever writes, and an older build's wake does not leave a
 * false "closed by the owner" behind. On a real `asks.sqlite`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AgendaCreate, AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';
import { wakeTopic } from '../../../../daemon/lib/topics/statements.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
let busy = false;
let tick = 0;
const clock = {
  now: () =>
    `2026-12-27T09:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}.000Z`,
};
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: ((key: string) =>
      key === 'board' ? { runningOn: async () => (busy ? 1 : 0) } : { active: async () => [] }) as never,
  });
});
afterAll(async () => await rig.dispose());

const meta = (by = 'host') => ({ requestId: crypto.randomUUID(), by });
/**
 * Eight signs of its own, never digits alone: a title's bare numbers are no words to the near check, so "walnut question 12345678" would be
 * refused as a repeat of any open "walnut question …" before the row under test begins.
 */
const ownSigns = (): string => `n${crypto.randomUUID().slice(0, 8)}`;
const agenda = (on: AskId): AgendaCreate => ({
  agenda: {
    title: `${String(WORDS[Math.floor(Math.random() * 1000) % WORDS.length])} question ${ownSigns()}`,
    topic: on,
    premise: `Why now: ${ownSigns()}`,
    context: '',
    whereWeAre: 'Nothing yet.',
    rounds: [{ action: { type: 'got-it' }, after: 'Then.' }],
    links: { tasks: [], artifacts: [] },
  },
  urgency: 1,
});
const WORDS = [
  'harbour',
  'violin',
  'glacier',
  'marmot',
  'lantern',
  'quartz',
  'thistle',
  'biscuit',
  'cobalt',
  'meadow',
  'saffron',
  'tundra',
  'walnut',
  'zephyr',
  'orchid',
  'pebble',
  'ladder',
  'falcon',
  'ginger',
  'harvest',
  'iceberg',
  'juniper',
  'kettle',
  'lagoon',
  'mosaic',
  'nutmeg',
  'oyster',
  'pylon',
  'quiver',
  'riddle',
  'sundial',
  'trellis',
];
let counter = 0;
/** A topic of its own words each time: a ferret's create is refused when an open topic is near. */
const made = async (title?: string) => {
  tick += 1;
  counter += 1;
  const own = `${WORDS[counter % WORDS.length]} ${WORDS[(counter * 7 + 3) % WORDS.length]} ${WORDS[(counter * 13 + 5) % WORDS.length]} ${String(counter)}`;
  // A ferret leads it (it raised it), so what it may write is the ferret's; the owner closes it.
  return await topics.createTopic(
    'asks',
    { topic: { title: title ?? own, premise: `About ${own}`, tabs: [] } },
    meta('ferret-a'),
  );
};
/** What an older build or a crash leaves in the file: a plain statement, one transaction. */
const raw = async (sql: string, params: readonly unknown[]): Promise<void> => {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params: [...params] }],
    changes: [],
  });
  if (!done.ok) throw new Error('raw statement failed');
};
const stateOf = async (id: AskId): Promise<string> => (await rig.store().ask(Number(id.slice(1))))?.state ?? 'gone';
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const closed = async (why = 'done with it') => {
  const topic = await made();
  tick += 1;
  await topics.closeTopic('host', topic.id, why);
  expect(await stateOf(topic.id)).toBe('archived');
  return topic;
};

describe('the owner closes a topic', () => {
  test('it is archived (the word every build reads), and a ferret that does not lead it may not close it', async () => {
    const topic = await made();
    // A ferret that is no lead of it is refused (the lead's own close is `topic-tidy.test.ts`).
    expect(await refusal(topics.closeTopic('some-ferret', topic.id, undefined))).toContain('another lead');
    expect(await topics.closeTopic('host', topic.id, 'why')).toEqual({ closed: true });
    expect(await stateOf(topic.id)).toBe('archived');
    expect(await topics.closeTopic('host', topic.id, 'again')).toEqual({ closed: false });
  });
  test('a fact of a wrong shape is no fact: the topic is not shut by it', async () => {
    const topic = await made();
    const id = Number(topic.id.slice(1));
    await topics.closeTopic('host', topic.id, 'why');
    // The fact as a hand or another build may have left it: no `by`, then a name only, then a plain null.
    for (const wrong of ['{"v":1}', '{"v":1,"at":"x","by":"nobody"}', 'null']) {
      await raw(
        "UPDATE ask_versions SET content_json = json_set(content_json, '$.closed', json(?)) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
        [wrong, id, id],
      );
      const words = await topics.createAgenda('asks', agenda(topic.id), meta('ferret-a')).then(
        () => 'written',
        failure => (failure as Error).message,
      );
      expect(words, `${wrong} is no fact`).not.toContain('closed #T');
      await raw("UPDATE asks SET state = 'archived' WHERE id = ?", [id]);
    }
  });
  test('a close or an open that finds the topic changed under it is refused, never applied to a version it did not read', async () => {
    const store = rig.store();
    const real = store.commit.bind(store);
    const moveFirst = (prefix: string, id: number) => {
      let once = true;
      store.commit = (async (mutation: Parameters<typeof real>[0]) => {
        if (once && mutation.request.requestId.startsWith(prefix)) {
          once = false;
          await raw('UPDATE asks SET version = version + 1 WHERE id = ?', [id]);
        }
        return await real(mutation);
      }) as never;
    };
    try {
      const open = await made();
      moveFirst('close-topic', Number(open.id.slice(1)));
      expect(await refusal(topics.closeTopic('host', open.id, 'x'))).toContain('changed while it was closed');
      const shut = await closed();
      moveFirst('open-topic', Number(shut.id.slice(1)));
      expect(await refusal(topics.openTopic('host', shut.id))).toContain('changed while it was opened');
    } finally {
      store.commit = real as never;
    }
  });
  test('what a part of the machine raises on a closed topic is never lost: it is raised on no topic and the topic stays shut', async () => {
    const topic = await closed();
    const item = await topics.raiseAgenda('board', agenda(topic.id), {
      ...meta('board'),
      raiseKey: `k:${crypto.randomUUID()}`,
    });
    const [stored] = await rig.store().rows<{ topic_id: number; ask_id: number }>({
      sql: 'SELECT ask_id, topic_id FROM ask_objects WHERE ask_id = ? LIMIT 1',
      params: [Number(item.slice(1))],
    });
    expect(stored?.topic_id).toBe(stored?.ask_id);
    expect(await stateOf(topic.id)).toBe('archived');
    // The same raise again (same request id, same key) finds its first item.
    const one = { ...meta('board'), raiseKey: `k:${crypto.randomUUID()}` };
    const first = await topics.raiseAgenda('board', agenda(topic.id), one);
    expect(await topics.raiseAgenda('board', agenda(topic.id), one)).toBe(first);
  });
  test("a part's next round on its own answered item, written after the close, goes through and leaves the topic shut", async () => {
    const topic = await made();
    const choice = agenda(topic.id);
    const item = await topics.raiseAgenda(
      'board',
      {
        ...choice,
        agenda: {
          ...choice.agenda,
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'a', label: 'A' },
                  { id: 'b', label: 'B' },
                ],
                recommended: 'a',
                why: 'Because.',
              },
              after: 'Then.',
            },
          ],
        },
      } as never,
      { ...meta('board'), raiseKey: `k:${crypto.randomUUID()}` },
    );
    const asked = await topics.readAgenda(item as AskId, { existing: false });
    if (asked === undefined) throw new Error('no agenda');
    await topics.answerAgenda(
      'asks',
      item as AskId,
      { etag: asked.etag, reply: { type: 'choice', choice: 'a' } } as never,
      meta('device:phone'),
    );
    await raw("UPDATE asks SET state = 'answered' WHERE id = ?", [Number(item.slice(1))]);
    tick += 1;
    await topics.closeTopic('host', topic.id, 'done');
    const read = await topics.readAgenda(item as AskId, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    const next = {
      etag: read.etag,
      agenda: {
        ...read.agenda,
        rounds: [
          ...read.agenda.rounds.map(({ action, after }) => ({ action, after })),
          { action: { type: 'got-it' }, after: 'More.' },
        ],
      },
    };
    const done = await topics.replaceAgenda('board', item as AskId, next as never, meta('board'));
    expect(done.changed).toBe(true);
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test('the sentence names the Pacific day: a close at 11 PM Pacific is that day, not the next one in UTC', async () => {
    tick = 0;
    const topic = await made();
    const real = clock.now;
    clock.now = () => '2026-12-27T07:30:00.000Z';
    await topics.closeTopic('host', topic.id, 'late');
    clock.now = real;
    const words = await refusal(topics.createAgenda('asks', agenda(topic.id), meta('ferret-a')));
    expect(words).toContain('on 2026-12-26');
  });
  test('the route: the owner closes and opens, with a reason', async () => {
    const dispatch = routeDispatcher(topicRoutes(topics, undefined, false));
    const topic = await made();
    const call = async (path: string, body: unknown, headers: unknown = human) =>
      await dispatch({ method: 'POST', path, body: JSON.stringify(body), headers } as never);
    const closedNow = await call(`/v1/topics/${topic.id}/close`, { why: 'finished' });
    expect(jsonBody(closedNow)).toEqual({ closed: true });
    expect(await stateOf(topic.id)).toBe('archived');
    expect(jsonBody(await call(`/v1/topics/${topic.id}/open`, {}))).toEqual({ opened: true });
    expect(await stateOf(topic.id)).toBe('open');
  });
  test("a close that lands between the read and the write: a part's raise still arrives, on no topic", async () => {
    const topic = await made();
    const inner = rig.store();
    const num = Number(topic.id.slice(1));
    // The machine archived it (no fact): the raise reads it so and will wake it; the owner's close lands before the write.
    await raw("UPDATE asks SET state = 'archived' WHERE id = ?", [num]);
    let once = true;
    // A service over the same file whose store closes the topic just before the first write of the raise.
    const racing = new TopicsService({
      store: new Proxy(inner, {
        get: (target, key) =>
          key === 'commit'
            ? async (mutation: Parameters<typeof inner.commit>[0]) => {
                if (once) {
                  once = false;
                  await raw("UPDATE asks SET state = 'open' WHERE id = ?", [num]);
                  await topics.closeTopic('host', topic.id, 'late');
                }
                return await target.commit(mutation);
              }
            : (Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key)),
      }),
      asks: rig.service(),
      clock,
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
    const item = await racing.raiseAgenda('board', agenda(topic.id), {
      ...meta('board'),
      raiseKey: `k:${crypto.randomUUID()}`,
    });
    const [stored] = await inner.rows<{ topic_id: number; ask_id: number }>({
      sql: 'SELECT ask_id, topic_id FROM ask_objects WHERE ask_id = ? LIMIT 1',
      params: [Number(item.slice(1))],
    });
    expect(once).toBe(false);
    expect(stored?.topic_id).toBe(stored?.ask_id);
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test("a close that lands between the read and the write refuses a ferret's new item, who is told to read again", async () => {
    const topic = await made();
    const inner = rig.store();
    const num = Number(topic.id.slice(1));
    // The machine archived it (no fact): the raise reads it so and will wake it; the owner's close lands before the write.
    await raw("UPDATE asks SET state = 'archived' WHERE id = ?", [num]);
    let once = true;
    // A service over the same file whose store closes the topic just before the first write of the raise.
    const racing = new TopicsService({
      store: new Proxy(inner, {
        get: (target, key) =>
          key === 'commit'
            ? async (mutation: Parameters<typeof inner.commit>[0]) => {
                if (once) {
                  once = false;
                  await raw("UPDATE asks SET state = 'open' WHERE id = ?", [num]);
                  await topics.closeTopic('host', topic.id, 'late');
                }
                return await target.commit(mutation);
              }
            : (Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key)),
      }),
      asks: rig.service(),
      clock,
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
    const words = await refusal(racing.createAgenda('asks', agenda(topic.id), meta('ferret-a')));
    // The sentence first: a create refused for another reason, before the race, says so here.
    expect(words).toContain('no longer an open topic');
    expect(once).toBe(false);
    expect(await stateOf(topic.id)).toBe('archived');
  });

  test("a ferret's Request (a permission) on a closed topic is never lost: open in the Inbox, on no topic, the topic shut; its next round too", async () => {
    const topic = await closed();
    const choice = agenda(topic.id);
    const created = await topics.createAgenda(
      'asks',
      {
        ...choice,
        agenda: {
          ...choice.agenda,
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'allow', label: 'Allow' },
                  { id: 'deny', label: 'Deny' },
                ],
                recommended: 'allow',
                why: 'Because.',
              },
              after: 'Then.',
            },
          ],
        },
        request: {
          expiresAt: '2099-01-01T00:00:00.000Z',
          default: 'deny',
          problemKey: `k:${crypto.randomUUID()}`,
          yes: ['allow'],
        },
      } as never,
      meta('ferret-a'),
    );
    const [stored] = await rig.store().rows<{ topic_id: number; ask_id: number }>({
      sql: 'SELECT ask_id, topic_id FROM ask_objects WHERE ask_id = ? LIMIT 1',
      params: [Number(created.id.slice(1))],
    });
    expect(stored?.topic_id).toBe(stored?.ask_id);
    expect(await stateOf(topic.id)).toBe('archived');
    // Its next word (a whole write of the item) is written, and does not meet the sentence.
    const read = await topics.readAgenda(created.id as AskId, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    const done = await topics.replaceAgenda(
      'asks',
      created.id as AskId,
      { etag: read.etag, agenda: { ...read.agenda, whereWeAre: 'Still waiting.' } } as never,
      meta('ferret-a'),
    );
    expect(done.changed).toBe(true);
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test('two devices close at the same moment with different reasons: both are answered, the first reason stands', async () => {
    const topic = await made();
    const both = await Promise.all([
      topics.closeTopic('host', topic.id, 'one'),
      topics.closeTopic('host', topic.id, 'two'),
    ]);
    // The same request id and the same digest: the second is the first's answer, never a conflict.
    expect(both).toEqual([{ closed: true }, { closed: true }]);
    expect(await stateOf(topic.id)).toBe('archived');
  });
  /** An answered item on an open topic, written by a part ('board') or by the ferret that leads it, and a service whose store closes the topic just before the next write. */
  const answeredAndRacing = async (part: boolean) => {
    const topic = await made();
    const choice = agenda(topic.id);
    const body = {
      ...choice,
      agenda: {
        ...choice.agenda,
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'a', label: 'A' },
                { id: 'b', label: 'B' },
              ],
              recommended: 'a',
              why: 'Because.',
            },
            after: 'Then.',
          },
        ],
      },
    } as never;
    const item: AskId = part
      ? await topics.raiseAgenda('board', body, { ...meta('board'), raiseKey: `k:${crypto.randomUUID()}` })
      : (await topics.createAgenda('asks', body, meta('ferret-a'))).id;
    const asked = await topics.readAgenda(item, { existing: false });
    if (asked === undefined) throw new Error('no agenda');
    await topics.answerAgenda(
      'asks',
      item,
      { etag: asked.etag, reply: { type: 'choice', choice: 'a' } } as never,
      meta('device:phone'),
    );
    await raw("UPDATE asks SET state = 'answered' WHERE id = ?", [Number(item.slice(1))]);
    const read = await topics.readAgenda(item, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    const inner = rig.store();
    let armed = true;
    const racing = new TopicsService({
      store: new Proxy(inner, {
        get: (target, key) =>
          key === 'commit'
            ? async (mutation: Parameters<typeof inner.commit>[0]) => {
                if (armed) {
                  armed = false;
                  await topics.closeTopic('host', topic.id, 'late');
                }
                return await target.commit(mutation);
              }
            : (Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key)),
      }),
      asks: rig.service(),
      clock,
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
    const next = {
      etag: read.etag,
      agenda: {
        ...read.agenda,
        rounds: [
          ...read.agenda.rounds.map(({ action, after }) => ({ action, after })),
          { action: { type: 'got-it' }, after: 'More.' },
        ],
      },
    } as never;
    return { topic, item, racing, next, who: part ? 'board' : 'ferret-a', caller: part ? 'board' : 'asks' };
  };
  test("a close that lands between the read and the write of a part's next round: written without the wake, the topic stays shut", async () => {
    const { topic, item, racing, next, who, caller } = await answeredAndRacing(true);
    const done = await racing.replaceAgenda(caller, item, next, meta(who));
    expect(done.changed).toBe(true);
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test("the same race for a ferret's own item is told to read again, and nothing is written", async () => {
    const { topic, item, racing, next, who, caller } = await answeredAndRacing(false);
    expect(await refusal(racing.replaceAgenda(caller, item, next, meta(who)))).toContain('changed while you wrote it');
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test('what is no topic is refused, to close and to open', async () => {
    expect(await refusal(topics.closeTopic('host', 'A999999' as AskId, undefined))).toContain('is no topic');
    expect(await refusal(topics.openTopic('host', 'A999999' as AskId))).toContain('is no topic');
  });
  test('opening it again brings it back whole', async () => {
    const topic = await closed();
    expect(await topics.openTopic('host', topic.id)).toEqual({ opened: true });
    expect(await stateOf(topic.id)).toBe('open');
    expect(await topics.openTopic('host', topic.id)).toEqual({ opened: false });
  });
  test('the owner opens a topic that was archived by the machine too, whole', async () => {
    const topic = await made();
    const id = Number(topic.id.slice(1));
    await raw("UPDATE asks SET state = 'archived', version = version + 1 WHERE id = ?", [id]);
    expect(await topics.openTopic('host', topic.id)).toEqual({ opened: true });
    expect(await stateOf(topic.id)).toBe('open');
    expect(await refusal(topics.openTopic('some-ferret', topic.id))).toContain('another lead');
  });
});

describe('the five wakers leave a closed topic shut', () => {
  test("1. a ferret's new item on it is refused with the sentence, and the topic stays closed", async () => {
    const topic = await closed('finished');
    const words = await refusal(topics.createAgenda('asks', agenda(topic.id), meta('ferret-a')));
    expect(words).toContain(`closed #T${topic.id.slice(1)}`);
    expect(words).toContain('finished');
    expect(words).toContain('a new topic');
    expect(words).not.toContain('without one');
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test('1b. a close that lands between the read and the write wins too: the guard is in the SQL of the wake itself', async () => {
    const topic = await closed();
    const at = clock.now();
    const done = await rig.store().commit({
      request: { caller: 'asks', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [wakeTopic(Number(topic.id.slice(1)), at)],
      changes: [],
    });
    expect(done.ok).toBe(false);
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test('2. a new round on an item the owner answered is refused (a round after the reply is what would wake the topic)', async () => {
    tick += 1;
    const topic = await made();
    const choice = agenda(topic.id);
    const item = await topics.createAgenda(
      'asks',
      {
        ...choice,
        agenda: {
          ...choice.agenda,
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'a', label: 'A' },
                  { id: 'b', label: 'B' },
                ],
                recommended: 'a',
                why: 'Because.',
              },
              after: 'Then.',
            },
          ],
        },
      } as never,
      meta('ferret-a'),
    );
    const asked = await topics.readAgenda(item.id as AskId, { existing: false });
    if (asked === undefined) throw new Error('no agenda');
    await topics.answerAgenda(
      'asks',
      item.id as AskId,
      { etag: asked.etag, reply: { type: 'choice', choice: 'a' } } as never,
      meta('device:phone'),
    );
    // The reply leaves the item answered: the ferret's next round is what would wake the topic.
    await raw("UPDATE asks SET state = 'answered' WHERE id = ?", [Number(item.id.slice(1))]);
    await topics.closeTopic('host', topic.id, 'closed it');
    const read = await topics.readAgenda(item.id as AskId, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    const words = await refusal(
      topics.replaceAgenda(
        'asks',
        item.id as AskId,
        {
          etag: read.etag,
          agenda: {
            ...read.agenda,
            rounds: [
              ...read.agenda.rounds.map(({ action, after }) => ({ action, after })),
              { action: { type: 'got-it' }, after: 'More.' },
            ],
          },
        } as never,
        meta('ferret-a'),
      ),
    );
    expect(words).toContain('Nothing more on this');
    expect(await stateOf(topic.id)).toBe('archived');
  });
  test("3. a ferret's put of the topic itself is refused, and the owner's own write opens it", async () => {
    const topic = await closed('not now');
    const read = await topics.readTopic(topic.id, { existing: false });
    if (read === undefined) throw new Error('no topic');
    const put = { etag: read.etag, topic: { ...read.topic, premise: 'A new premise' } } as never;
    expect(await refusal(topics.replaceTopic('asks', topic.id, put, meta('ferret-a'), { ferret: true }))).toContain(
      'closed',
    );
    expect(await stateOf(topic.id)).toBe('archived');
    await topics.replaceTopic('asks', topic.id, put, meta('host'));
    expect(await stateOf(topic.id)).toBe('open');
  });
  test('4. a task that runs on it does not wake it (touch), and nothing is marked for a second look', async () => {
    const topic = await closed();
    busy = true;
    try {
      await topics.touch(topic.id);
    } finally {
      busy = false;
    }
    expect(await stateOf(topic.id)).toBe('archived');
    const marked = await rig.store().rows<{ verify_pending: string | null }>({
      sql: 'SELECT verify_pending FROM ask_objects WHERE ask_id = ? LIMIT 1',
      params: [Number(topic.id.slice(1))],
    });
    expect(marked[0]?.verify_pending ?? null).toBeNull();
  });
  test('5. the second look at the start (a mark an older archive left) does not wake it, with work running', async () => {
    const topic = await closed();
    await raw('UPDATE ask_objects SET verify_pending = ? WHERE ask_id = ?', ['mark#1', Number(topic.id.slice(1))]);
    busy = true;
    try {
      await topics.reconcileArchivedTopics();
    } finally {
      busy = false;
    }
    expect(await stateOf(topic.id)).toBe('archived');
  });
});

describe('an older build', () => {
  test('wakes the topic and archives it again: nobody reads "closed by the owner" about something that archived itself', async () => {
    const topic = await closed();
    const id = Number(topic.id.slice(1));
    // What an older build does: open again, then archive (each moves the version).
    await raw("UPDATE asks SET state = 'open', version = version + 1 WHERE id = ?", [id]);
    await raw("UPDATE asks SET state = 'archived', version = version + 1 WHERE id = ?", [id]);
    const row = await rig.store().ask(id);
    if (row === undefined) throw new Error('gone');
    // It is archived and open work may wake it again as it always did: the fact does not count at this version.
    busy = true;
    try {
      await topics.touch(topic.id);
    } finally {
      busy = false;
    }
    expect(await stateOf(topic.id)).toBe('open');
  });
});

describe('the lead is told that the owner closed its topic', () => {
  const told: { to: string; text: string; sendId: string }[] = [];
  let refuse = false;
  let telling: TopicsService;
  beforeAll(() => {
    telling = new TopicsService({
      store: rig.store(),
      asks: rig.service(),
      clock,
      publish: { changed: () => undefined },
      activity: ((key: string) =>
        key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] }) as never,
      // Every ferret here is a person's own, so each one hears what is done to its own topics.
      ferretFacts: async () => ({ ended: false, mode: 'interactive' }),
      tell: async (to, text, sendId) => {
        if (refuse) throw new Error('nobody there');
        told.push({ to, text, sendId });
      },
    });
  });

  test('one line goes to the ferret that leads it, with who closed it and why, once', async () => {
    told.length = 0;
    const topic = await made();
    tick += 1;
    await telling.closeTopic('host', topic.id, 'the harbour is done');
    expect(told).toHaveLength(1);
    expect(told[0]?.to).toBe('ferret-a');
    expect(told[0]?.text).toContain(`The owner closed #T${topic.id.slice(1)}`);
    expect(told[0]?.text).toContain('the harbour is done');
    expect(told[0]?.sendId).toContain(`topic-closed:${topic.id.slice(1)}:`);
    // Closing again says nothing more: it was already closed.
    await telling.closeTopic('host', topic.id, 'again');
    expect(told).toHaveLength(1);
  });

  test('a ferret that cannot be told never undoes the close', async () => {
    told.length = 0;
    refuse = true;
    try {
      const topic = await made();
      tick += 1;
      expect(await telling.closeTopic('host', topic.id, undefined)).toEqual({ closed: true });
      expect(await stateOf(topic.id)).toBe('archived');
      expect(told).toHaveLength(0);
    } finally {
      refuse = false;
    }
  });

  test('a topic with no lead, or one led by the owner, tells nobody', async () => {
    told.length = 0;
    const own = await telling.createTopic(
      'asks',
      { topic: { title: 'The owner wrote this one', premise: 'Owner words', tabs: [] } },
      meta('host'),
    );
    tick += 1;
    await telling.closeTopic('host', own.id, undefined);
    expect(told).toHaveLength(0);
  });

  test('opening it again takes the line back: the lead reads the close and then that the work goes on; a failed tell never undoes the opening', async () => {
    told.length = 0;
    const topic = await made();
    tick += 1;
    await telling.closeTopic('host', topic.id, 'by mistake');
    tick += 1;
    expect(await telling.openTopic('host', topic.id)).toEqual({ opened: true });
    expect(told.map(each => each.to)).toEqual(['ferret-a', 'ferret-a']);
    expect(told[0]?.text).toContain('closed #T');
    expect(told[1]?.text).toContain(`The owner opened #T${topic.id.slice(1)} again on`);
    expect(told[1]?.text).toContain('go on with it');
    expect(told[1]?.sendId).toContain(`topic-opened:${topic.id.slice(1)}:`);
    refuse = true;
    try {
      tick += 1;
      await telling.closeTopic('host', topic.id, undefined);
      tick += 1;
      expect(await telling.openTopic('host', topic.id)).toEqual({ opened: true });
      expect(await stateOf(topic.id)).toBe('open');
    } finally {
      refuse = false;
    }
  });

  test('a topic the machine put away tells nobody when it is opened: nobody was told it was closed', async () => {
    told.length = 0;
    const topic = await made();
    await raw("UPDATE asks SET state = 'archived', version = version + 1 WHERE id = ?", [Number(topic.id.slice(1))]);
    tick += 1;
    expect(await telling.openTopic('host', topic.id)).toEqual({ opened: true });
    expect(told).toHaveLength(0);
  });

  test('a service with nobody to tell closes as before', async () => {
    const topic = await made();
    tick += 1;
    expect(await topics.closeTopic('host', topic.id, undefined)).toEqual({ closed: true });
  });
});
