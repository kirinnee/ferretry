import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { clearAnswering, markAnswering } from '../../../../daemon/lib/topics/statements.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * The refusals of the item door, each one asked for as a ferret or the owner would: a topic that is not yours, a page the topic does not
 * have, a plain version that is too long, a rewrite without its topic, an item that is closed, an item moved to another topic, a repeated
 * tick, a finish of a closed item. Every test fails if its sentence or its status is the wrong one.
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
/** The routes with the ferret's checks on (what a ferret's own put is held to). */
let strict: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
    ferretFacts: async ferret => ({ ended: false, project: ferret === 'f-ref-2' ? 'bakery' : 'orchard' }),
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
  strict = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown, extra: Record<string, string> = {}) =>
  await call({
    method,
    path,
    headers: { ...(who as Record<string, string>), ...extra } as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const sendStrict = async (method: string, path: string, who: object, body?: unknown) =>
  await strict({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const textOf = (response: { body?: unknown }): string => {
  const parsed = typeof response.body === 'string' ? safe(response.body) : response.body;
  return typeof (parsed as { error?: unknown })?.error === 'string'
    ? (parsed as { error: string }).error
    : String(response.body);
};
function safe(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const topicOf = async (who: object, title: string, tabs: unknown[] = []) =>
  (jsonBody(await send('POST', '/v1/topics', who, { topic: { title, premise: 'P', tabs } })) as { id: string }).id;

const item = (topic: string, title: string, over: Record<string, unknown> = {}) =>
  itemFile({
    topic,
    title,
    type: 'got-it',
    about: 'Why it matters.',
    where: 'Where it stands.',
    need: 'Press Got it.',
    tabs: 'not-needed',
    after: 'It will be done.',
    ...over,
  });
const raise = async (who: object, body: Record<string, unknown>) => {
  const made = await send('POST', '/v1/agendas', who, { item: body });
  expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};
const etagOf = async (id: string) => (jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string }).etag;

describe('raising an item', () => {
  test('that asks nothing is refused and names the topic it belongs on; nothing is made, and no topic waits on the owner', async () => {
    const lead = agentIn('f-ref-20');
    const topic = await topicOf(lead, 'Orchard notes');
    const before = (await rig.service().find('owner', { in: 'ferret:f-ref-20' })).rows.length;
    for (const body of [
      item(topic, 'The orchard has plums', { ack: false }),
      { ...item(topic, 'The meadow has bees', { ack: false }), topic: undefined, newTopic: 'Meadow notes' },
    ]) {
      const made = await send('POST', '/v1/agendas', lead, { item: body });
      expect(made.status).toBe(400);
      expect(textOf(made)).toBe(
        'This got-it asks nothing of the owner (ack: false), so it is not an item: what only stays true is a topic (`fy topic new --file f`, or `fy topic put <id> --file f`); if there is an answer or a result to read, leave `ack` out.',
      );
    }
    expect((await rig.service().find('owner', { in: 'ferret:f-ref-20' })).rows).toHaveLength(before);
    // The topic itself, even one whose row says it is the owner's turn, never waits on the owner.
    await rig.db().mutate({
      request: { caller: 'test', requestId: 'topic-turn', digest: 'x', result: '{}' },
      statements: [{ sql: "UPDATE asks SET waiting = 'owner' WHERE id = ?", params: [Number(topic.slice(1))] }],
    });
    expect((await rig.service().find('owner', { in: 'me' })).rows.map(row => String(row.id))).not.toContain(topic);
    // The same words with something to press are an item.
    expect((await send('POST', '/v1/agendas', lead, { item: item(topic, 'The orchard has plums') })).status).toBe(200);
  });

  test('that only sends the owner to another approval is given back, when it is made and when it is rewritten', async () => {
    const lead = agentIn('f-ref-21');
    const topic = await topicOf(lead, 'Shed approvals');
    const todo = (steps: string[]) =>
      item(topic, 'The shed', {
        type: 'todo',
        need: 'Do these two.',
        steps: steps.map((text, at) => ({ id: `s${at}`, text })),
      });
    const pointer = 'Approve the plan of the shed on your agenda, then tick this';
    const refused = await send('POST', '/v1/agendas', lead, { item: todo(['Buy green paint', pointer]) });
    expect(refused.status).toBe(400);
    expect(textOf(refused)).toBe(
      `"${pointer}" only sends the owner to another item, and the Approve on that item is the approval: leave it out and wait for the answer there.`,
    );
    const id = await raise(lead, todo(['Buy green paint', 'Clear the shelf']));
    const rewritten = await send('PUT', `/v1/agendas/${id}`, lead, {
      item: todo(['Buy green paint', 'Go and approve ^A3']),
      etag: await etagOf(id),
    });
    expect([rewritten.status, textOf(rewritten)]).toEqual([400, expect.stringContaining('leave it out')]);
  });

  test('on the topic of a ferret of another project is forbidden', async () => {
    const lead = agentIn('f-ref-1');
    const topic = await topicOf(lead, 'Fence plans');
    const made = await send('POST', '/v1/agendas', agentIn('f-ref-2'), { item: item(topic, 'Borrowed topic') });
    expect(made.status).toBe(403);
    expect(textOf(made)).toContain('is no topic of a ferret of your project');
  });

  test('that shows a page the topic does not have names the pages it may use', async () => {
    const lead = agentIn('f-ref-3');
    const topic = await topicOf(lead, 'Shed plans');
    const made = await send('POST', '/v1/agendas', lead, {
      item: item(topic, 'Show a missing page', { tabs: [{ id: 'plan', 'from-topic': 'nopage' }] }),
    });
    expect(made.status).toBe(400);
    expect(textOf(made)).toContain('has no page "nopage" to show: name one of its pages');
  });

  test('whose plain version is longer than the limit is refused with its length', async () => {
    const lead = agentIn('f-ref-4');
    const topic = await topicOf(lead, 'Long pages', [
      { id: 'p1', title: 'The long title of the plan page, longer than its id', type: 'text', body: 'A short page.' },
    ]);
    const own = (id: string, size: number) => ({ id, title: id, body: 'x'.repeat(size) });
    // the own pages are just under the limit the file is held to (63,975 of 64,000); the three pages shown from the topic add their
    // reference lines, which name the page by its long title where the file's own count has its short id: only the plain version is over
    const made = await send('POST', '/v1/agendas', lead, {
      item: item(topic, 'Four long pages', {
        tabs: [
          own('one', 17_000),
          own('two', 17_000),
          own('three', 17_000),
          own('four', 12_805),
          { id: 'a', 'from-topic': 'p1' },
          { id: 'b', 'from-topic': 'p1' },
          { id: 'c', 'from-topic': 'p1' },
        ],
      }),
    });
    expect([made.status, textOf(made)]).toEqual([
      409,
      expect.stringMatching(/^the plain version of this item is \d+ characters and holds at most 64000: shorten it$/u),
    ]);
    expect(textOf(made)).toMatch(
      /the plain version of this item is \d+ characters and holds at most 64000: shorten it/u,
    );
  });
});

describe('rewriting an item', () => {
  test('without the topic it is on it stays there; one that names another topic is written and stays too', async () => {
    const lead = agentIn('f-ref-5');
    const topic = await topicOf(lead, 'First topic');
    const other = await topicOf(lead, 'Second topic');
    const id = await raise(lead, item(topic, 'Stays here'));
    const bare = await send('PUT', `/v1/agendas/${id}`, lead, {
      etag: await etagOf(id),
      item: { ...item(topic, 'Stays here', { where: 'Written again.' }), topic: undefined, newTopic: 'Another one' },
    });
    expect([bare.status, jsonBody(bare)]).toMatchObject([200, { changed: true }]);
    const topicNow = async () => (jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { topic: string }).topic;
    expect(await topicNow()).toBe(topic);
    const body = { etag: await etagOf(id), item: item(other, 'Stays here', { where: 'Moved.' }) };
    const once = { ...lead, 'x-fy-request-id': 'stays-once' };
    const moved = await send('PUT', `/v1/agendas/${id}`, once, body);
    // The words are written, the item stays, and the ferret reads where.
    expect([moved.status, jsonBody(moved)]).toMatchObject([
      200,
      {
        changed: true,
        hint: expect.stringContaining(`^${id} stays linked to #T${topic.slice(1)}, not #T${other.slice(1)}`),
      },
    ]);
    // The answer may be lost on its way: the same request again says it too.
    expect(jsonBody(await send('PUT', `/v1/agendas/${id}`, once, body))).toEqual(jsonBody(moved));
    expect(await topicNow()).toBe(topic);
    expect(JSON.stringify(jsonBody(await send('GET', `/v1/agendas/${id}`, human)))).toContain('Moved.');
  });

  test('that is closed takes no further rounds', async () => {
    const lead = agentIn('f-ref-6');
    const topic = await topicOf(lead, 'Closed topic');
    const id = await raise(lead, item(topic, 'Soon closed'));
    const etag = await etagOf(id);
    await rig
      .service()
      .close('asks', id as never, { reason: 'dismissed' }, { requestId: 'ref-6-close', by: 'host' } as never);
    const put = await send('PUT', `/v1/agendas/${id}`, lead, {
      etag,
      item: item(topic, 'Soon closed', { where: 'Again.' }),
    });
    expect(textOf(put)).toContain('it takes no further rounds');
  });
});

describe('ticking and finishing', () => {
  test('the same tick sent twice with one request id is answered from the first, and a tick on a closed item is refused', async () => {
    const lead = agentIn('f-ref-7');
    const topic = await topicOf(lead, 'Tick twice');
    const id = await raise(
      lead,
      item(topic, 'Two jobs', {
        type: 'todo',
        steps: [
          { id: 'one', text: 'First job' },
          { id: 'two', text: 'Second job' },
        ],
      }),
    );
    const tick = { round: 1, step: 'one', text: 'First job', done: true };
    const first = await send('PUT', `/v1/agendas/${id}/ticks`, human, tick, { 'x-fy-request-id': 'ref-7-tick' });
    const again = await send('PUT', `/v1/agendas/${id}/ticks`, human, tick, { 'x-fy-request-id': 'ref-7-tick' });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(jsonBody(again)).toEqual(jsonBody(first));
    await rig
      .service()
      .close('asks', id as never, { reason: 'dismissed' }, { requestId: 'ref-7-close', by: 'host' } as never);
    const late = await send('PUT', `/v1/agendas/${id}/ticks`, human, { ...tick, step: 'two', text: 'Second job' });
    expect(textOf(late)).toContain('its steps are not ticked any more');
  });

  test('done --result on a closed item is refused, and says what state it is in', async () => {
    const lead = agentIn('f-ref-8');
    const topic = await topicOf(lead, 'Finish closed');
    const id = await raise(lead, item(topic, 'Closed then finished'));
    await rig
      .service()
      .close('asks', id as never, { reason: 'dismissed' }, { requestId: 'ref-8-close', by: 'host' } as never);
    await expect(
      topics.finishAgenda(id as never, 'All done.', { requestId: 'ref-8-fin', by: 'f-ref-8' }),
    ).rejects.toThrow(/takes no further rounds/u);
  });
});

const legacyAgenda = (topic: string, title: string, premise: string, where = 'Waiting on you.') => ({
  title,
  topic,
  premise,
  context: '',
  whereWeAre: where,
  rounds: [
    {
      action: {
        type: 'choice',
        options: [
          { id: 'yes', label: 'Yes', detail: 'Do it.' },
          { id: 'no', label: 'No', detail: 'Leave it.' },
        ],
        recommended: 'yes',
        why: 'It is cheap.',
      },
      after: 'I carry on.',
    },
  ],
  links: { tasks: [], artifacts: [] },
});

describe('the old way of writing an agenda, as a ferret', () => {
  test('a rewrite that names nothing unchanged is written', async () => {
    const lead = agentIn('f-ref-9');
    const topic = await topicOf(lead, 'Old way topic');
    const made = await send('POST', '/v1/agendas', lead, {
      agenda: legacyAgenda(topic, 'Old way question', 'Which wall?'),
    });
    expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
    const id = (jsonBody(made) as { id: string }).id;
    const etag = await etagOf(id);
    const put = await sendStrict('PUT', `/v1/agendas/${id}`, lead, {
      etag,
      agenda: legacyAgenda(topic, 'Old way question', 'Which wall?', 'Still waiting; the paint is bought.'),
    });
    expect([put.status, jsonBody(put)]).toMatchObject([200, { changed: true }]);
  });

  test('the same question with the same options after he answered it is refused', async () => {
    const lead = agentIn('f-ref-10');
    const topic = await topicOf(lead, 'Answered old way topic');
    const made = await send('POST', '/v1/agendas', lead, {
      agenda: legacyAgenda(topic, 'Answered question', 'Which door?'),
    });
    const id = (jsonBody(made) as { id: string }).id;
    const etag = await etagOf(id);
    const answered = await send('POST', `/v1/agendas/${id}/answer`, human, {
      etag,
      reply: { type: 'choice', choice: 'yes' },
    });
    expect(answered.status).toBe(200);
    const again = await sendStrict('PUT', `/v1/agendas/${id}`, lead, {
      etag: await etagOf(id),
      stillTrue: ['premise', 'context', 'recommendation', 'options'],
      agenda: {
        ...legacyAgenda(topic, 'Answered question', 'Which door?', 'The same question again.'),
        rounds: [
          ...legacyAgenda(topic, 'Answered question', 'Which door?').rounds,
          ...legacyAgenda(topic, 'Answered question', 'Which door?').rounds,
        ],
      },
    });
    expect(again.status).toBe(400);
    expect(textOf(again)).toContain('the owner already answered this question with these options');
  });

  test('a ferret rewriting an old board item as a topic is told to use the item verb', async () => {
    const who = 'f-ref-11';
    const ref = await rig.service().raise(
      who,
      {
        kind: 'choice',
        title: 'Old board item',
        why: 'Because',
        about: { kind: 'ferret', ref: who },
        raisedBy: 'agent',
        from: who,
        options: [{ label: 'Red' }, { label: 'Green' }],
      } as never,
      { requestId: 'ref-11' } as never,
    );
    const put = await sendStrict('PUT', `/v1/topics/${ref}`, agentIn(who), {
      etag: `${ref}.v1`,
      topic: { title: 'Old board item', premise: 'P', context: '', tabs: [] },
    });
    expect(put.status).toBe(400);
    expect(textOf(put)).toContain('is an agenda item: rewrite it with fy agenda put');
  });
});

describe('finishing with a long result', () => {
  test('the same long result again is no second write: its full words are compared, not a clipped line', async () => {
    const lead = agentIn('f-ref-12');
    const topic = await topicOf(lead, 'Long result topic');
    const id = await raise(lead, item(topic, 'A long ending'));
    const long = `We tried ${'a very long list of the things we tried '.repeat(12)}and then stopped.`;
    const first = await topics.finishAgenda(id as never, long, { requestId: 'ref-12a', by: 'f-ref-12' });
    const again = await topics.finishAgenda(id as never, long, { requestId: 'ref-12b', by: 'f-ref-12' });
    expect([first.finished, again.finished]).toEqual([true, false]);
    const other = await topics.finishAgenda(id as never, `${long} Then one more thing.`, {
      requestId: 'ref-12c',
      by: 'f-ref-12',
    });
    expect(other.finished).toBe(true);
  });
});

describe('a near item', () => {
  test('a result raised again with the same words, still open, is the one that stands', async () => {
    const lead = agentIn('f-ref-14');
    const topic = await topicOf(lead, 'Repeated words topic');
    const add = async () => {
      const made = await sendStrict('POST', '/v1/agendas', lead, { item: item(topic, 'The fence is painted') });
      expect([made.status, made.status === 200 ? '' : textOf(made)]).toEqual([200, '']);
      return (jsonBody(made) as { id: string }).id;
    };
    expect(await add()).toBe(await add());
  });
});

describe('the old way of writing an agenda: what counts as changed', () => {
  test('a rewrite that changes only the title, or only the round text, is a change that still names what stayed', async () => {
    const lead = agentIn('f-ref-15');
    const topic = await topicOf(lead, 'Changed parts topic');
    const base = legacyAgenda(topic, 'Changed parts question', 'Which gate?');
    const made = await send('POST', '/v1/agendas', lead, { agenda: base });
    const id = (jsonBody(made) as { id: string }).id;
    const names = ['premise', 'whereWeAre', 'recommendation', 'options'];
    const titleOnly = await sendStrict('PUT', `/v1/agendas/${id}`, lead, {
      etag: await etagOf(id),
      stillTrue: names,
      agenda: { ...base, title: 'Changed parts question, new title' },
    });
    expect([titleOnly.status, titleOnly.status === 200 ? '' : textOf(titleOnly)]).toEqual([200, '']);
    const afterOnly = await sendStrict('PUT', `/v1/agendas/${id}`, lead, {
      etag: await etagOf(id),
      stillTrue: names,
      agenda: {
        ...base,
        title: 'Changed parts question, new title',
        rounds: [{ ...base.rounds[0], after: 'I paint it then.' }],
      },
    });
    expect([afterOnly.status, afterOnly.status === 200 ? '' : textOf(afterOnly)]).toEqual([200, '']);
    const linksOnly = await sendStrict('PUT', `/v1/agendas/${id}`, lead, {
      etag: await etagOf(id),
      stillTrue: names,
      agenda: {
        ...base,
        title: 'Changed parts question, new title',
        rounds: [{ ...base.rounds[0], after: 'I paint it then.' }],
        links: { tasks: [], artifacts: [{ kind: 'plan', title: 'The gate plan', ref: 'plans/gate.md' }] },
      },
    });
    expect([linksOnly.status, linksOnly.status === 200 ? '' : textOf(linksOnly)]).toEqual([200, '']);
    expect(JSON.stringify(jsonBody(await send('GET', `/v1/agendas/${id}`, human)))).toContain('plans/gate.md');
  });
});

const idNumber = (id: string): number => Number(id.replace(/^[A-Za-z]+/u, ''));
const tickBody = { round: 1, step: 'one', text: 'First job', done: true };
const twoJobs = (topic: string, title: string) =>
  item(topic, title, {
    type: 'todo',
    steps: [
      { id: 'one', text: 'First job' },
      { id: 'two', text: 'Second job' },
    ],
  });
const meta = (requestId: string) => ({ requestId, by: 'host' }) as never;

describe('ticks after a restart, while an answer is out, and against a second writer', () => {
  test('after a restart the same request id with the same body is the same result and ticks once; with another body it is refused', async () => {
    const lead = agentIn('f-ref-16');
    const topic = await topicOf(lead, 'Tick after restart');
    const id = await raise(lead, twoJobs(topic, 'Two jobs again'));
    let published = 0;
    const later = new TopicsService({
      store: rig.store(),
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => void published++ },
      activity: idle,
    });
    const first = await topics.tickItem('host', id as never, tickBody, meta('ref-16-tick'));
    expect(first.changed).toBe(true);
    // a new service object over the same store: the memory of receipts is gone, the store's own ledger is not
    const again = await later.tickItem('host', id as never, tickBody, meta('ref-16-tick'));
    expect(again).toEqual(first);
    expect(published).toBe(0);
    await expect(
      later.tickItem('host', id as never, { ...tickBody, step: 'two', text: 'Second job' }, meta('ref-16-tick')),
    ).rejects.toThrow(/request id|reused|already/iu);
  });

  test('while an answer is being applied a tick, a rewrite and a finish are refused as busy and nothing changes', async () => {
    const lead = agentIn('f-ref-17');
    const topic = await topicOf(lead, 'Busy item');
    const id = await raise(lead, twoJobs(topic, 'Busy two jobs'));
    const row = await rig.store().ask(idNumber(id));
    expect(row).toBeDefined();
    const marked = await rig.store().commit({
      request: { caller: 'host', requestId: 'ref-17-mark', digest: 'ref-17', result: '{}' },
      statements: [markAnswering(idNumber(id), (row as { version: number }).version, '{"attempt":"ref-17"}')],
      changes: [],
    } as never);
    expect(marked.ok).toBe(true);
    const before = await etagOf(id);
    await expect(topics.tickItem('host', id as never, tickBody, meta('ref-17-tick'))).rejects.toThrow(
      /an answer is being applied/u,
    );
    const put = await send('PUT', `/v1/agendas/${id}`, lead, {
      etag: before,
      item: twoJobs(topic, 'Busy two jobs, new'),
    });
    expect([put.status, textOf(put)].join(' ')).toContain('an answer is being applied');
    await expect(
      topics.finishAgenda(id as never, 'All done.', { requestId: 'ref-17-finish', by: 'f-ref-17' }),
    ).rejects.toThrow(/an answer is being applied/u);
    expect(await etagOf(id)).toBe(before);
    // the same refusals from the service's own check: the per-item lock of the asks service settles first with the same words, so let the call past it
    const asks = rig.service();
    const unlocked = new Proxy(asks, {
      get: (target, key) => {
        if (key === 'exclusive') return async (_ref: unknown, run: () => Promise<unknown>) => await run();
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const guarded = new TopicsService({
      store: rig.store(),
      asks: unlocked as never,
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: idle,
    });
    await expect(guarded.tickItem('host', id as never, tickBody, meta('ref-17-tick-b'))).rejects.toThrow(
      /tick again shortly/u,
    );
    await expect(
      guarded.replaceItem(
        'f-ref-17',
        id as never,
        { etag: before, item: twoJobs(topic, 'Busy two jobs, newer') } as never,
        {
          requestId: 'ref-17-put-b',
          by: 'f-ref-17',
        } as never,
      ),
    ).rejects.toMatchObject({ code: 'busy' });
    await rig.store().commit({
      request: { caller: 'host', requestId: 'ref-17-clear', digest: 'ref-17c', result: '{}' },
      statements: [clearAnswering(idNumber(id))],
      changes: [],
    } as never);
  });

  test('a tick that loses the race to a second writer is refused as changed while you ticked it, with nothing stored or published', async () => {
    const lead = agentIn('f-ref-18');
    const topic = await topicOf(lead, 'Stale tick');
    const id = await raise(lead, twoJobs(topic, 'Stale two jobs'));
    const real = rig.store();
    let published = 0;
    const losing = new Proxy(real, {
      get: (target, key) => {
        if (key === 'commit') return async () => ({ ok: false, error: { kind: 'stale', message: 'the row changed' } });
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const racing = new TopicsService({
      store: losing,
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => void published++ },
      activity: idle,
    });
    await expect(racing.tickItem('host', id as never, tickBody, meta('ref-18-tick'))).rejects.toThrow(
      /changed while you ticked it/u,
    );
    expect(published).toBe(0);
    const ok = await topics.tickItem('host', id as never, tickBody, meta('ref-18-ok'));
    expect(ok.changed).toBe(true);
  });
});
