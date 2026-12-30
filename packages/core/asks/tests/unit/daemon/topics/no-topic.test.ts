/**
 * An item with no topic (step 4 of the untangling): while the Topics plugin is off an item is on none, stored under its OWN id. Every row
 * here says what must hold when topics are switched between two writes: nothing is made twice, nothing is refused, no link is lost.
 */
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { AskRefusedError } from '../../../../contract/v2/index.ts';
import { planObject, type ObjectDb } from '../../../../daemon/lib/topics/statements.ts';
import { FrozenAgendaBodySchema } from '../../../support/frozen/agenda-body-0cea98bb65.ts';
import { agentIn, human } from '../routes/support.ts';
import { CHOICE, GOT_IT, bodyOf, minutes, type RequestsRig, requestsRig } from '../requests/support.ts';

const LEAD = 'f-lead';
const lead = agentIn(LEAD);
let on = false;
let r: RequestsRig;
let seq = 0;
const rid = (): string => {
  seq += 1;
  return `no-topic-${seq}`;
};

beforeEach(async () => {
  on = false;
  r = await requestsRig({ topicsLive: () => on, project: 'orchard' });
});
afterEach(async () => await r.dispose());

type Made = { id: string; etag: string; topic: string };
const post = async (path: string, body: unknown, who: object = lead, id = rid()) =>
  await r.send('POST', path, { ...who, 'x-fy-request-id': id }, body);
const put = async (id: string, body: unknown, who: object = lead) =>
  await r.send('PUT', `/v1/agendas/${id}`, { ...who, 'x-fy-request-id': rid() }, body);
const good = (response: Awaited<ReturnType<typeof post>>): never => {
  expect([response.status, response.status === 200 ? '' : response.body]).toEqual([200, '']);
  return bodyOf(response);
};
const why = (response: Awaited<ReturnType<typeof post>>): string => {
  expect(response.status).toBeGreaterThanOrEqual(400);
  return String(response.body);
};
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (id: string) => good(await r.send('GET', `/v1/agendas/${id}`, human)) as any;
const stored = async (id: string) => (await r.rig.store().one<ObjectDb>(planObject(Number(id.slice(1))))) as ObjectDb;
const topicCount = async (): Promise<number> =>
  (
    (
      await r.rig
        .store()
        .rows<{ n: number }>({ sql: "SELECT count(*) AS n FROM asks WHERE kind = 'topic' LIMIT 1", params: [] })
    )[0] as { n: number }
  ).n;

const item = (over: Record<string, unknown> = {}) =>
  itemFile({
    title: 'Three jobs on the frame',
    type: 'todo',
    about: 'The frame needs three jobs.',
    where: 'The base is level.',
    need: 'Tick them as you finish.',
    tabs: 'not-needed',
    steps: [
      { id: 'level', text: 'Check the base' },
      { id: 'brace', text: 'Fit the braces' },
    ],
    after: 'Then the roof is ordered.',
    ...over,
  });
const plain = (over: Record<string, unknown> = {}) => ({
  title: 'The roof is on',
  premise: 'The shed has a roof.',
  whereWeAre: 'It is dry inside.',
  rounds: [{ action: { type: 'got-it' }, after: 'Nothing more.' }],
  ...over,
});
const add = async (over: Record<string, unknown> = {}, id = rid()): Promise<Made> =>
  good(await post('/v1/agendas', { item: item(over) }, lead, id));
/** A topic of the lead's, made while topics are on. */
const makeTopic = async (title = 'Garden shed'): Promise<Made> => {
  const was = on;
  on = true;
  const made = good(
    await post('/v1/topics', {
      topic: {
        title,
        premise: 'Build the shed.',
        context: '',
        tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: 'Frame first.' }],
      },
      newItem: { reason: 'fixture' },
    }),
  ) as Made;
  on = was;
  return made;
};

describe('a new item while topics are off', () => {
  test('is on none: its own id is stored and answered, and no topic is made', async () => {
    const made = await add();
    expect(made.topic).toBe(made.id);
    expect((await stored(made.id)).topic_id).toBe(Number(made.id.slice(1)));
    const back = await read(made.id);
    expect([back.topic, back.agenda.topic]).toEqual([made.id, made.id]);
    expect(back.lead).toBe(LEAD);
    expect(await topicCount()).toBe(0);
    // The build before this one parses what is stored as it always did.
    const { rounds, ...words } = back.agenda;
    expect(FrozenAgendaBodySchema.safeParse({ ...words, rounds }).success).toBe(true);
  });

  test('a file in the old words (newTopic) is taken, and no topic is made for it', async () => {
    const made = await add({ newTopic: 'Garden shed' });
    expect(made.topic).toBe(made.id);
    expect(await topicCount()).toBe(0);
  });

  test('today\u2019s plain body needs no topic either', async () => {
    const made = good(await post('/v1/agendas', { agenda: plain() })) as Made;
    expect((await read(made.id)).topic).toBe(made.id);
  });

  test('the same request again finds it, before and after topics are switched on; other words under it are refused', async () => {
    const first = await add({ newTopic: 'Garden shed' }, 'the-request');
    expect(await add({ newTopic: 'Garden shed' }, 'the-request')).toEqual(first);
    on = true;
    await r.restart();
    expect(await add({ newTopic: 'Garden shed' }, 'the-request')).toEqual(first);
    expect(await topicCount()).toBe(0);
    expect(why(await post('/v1/agendas', { item: item({ title: 'Other words' }) }, lead, 'the-request'))).toContain(
      'already used',
    );
  });

  test('a plain item and a rewrite sent again after the switch are answered from their stamp, not refused', async () => {
    const agenda = good(await post('/v1/agendas', { agenda: plain() }, lead, 'plain-request')) as Made;
    const made = await add({ newTopic: 'Garden shed' });
    const wet = { etag: made.etag, item: item({ newTopic: 'Garden shed', where: 'Wet.' }) };
    const send = async () =>
      good(await r.send('PUT', `/v1/agendas/${made.id}`, { ...lead, 'x-fy-request-id': 'put-request' }, wet));
    const written = await send();
    on = true;
    await r.restart();
    expect(good(await post('/v1/agendas', { agenda: plain() }, lead, 'plain-request'))).toEqual(agenda as never);
    expect(await send()).toEqual(written);
  });

  test('and one made with its topic while they were on is found with that topic after they are off', async () => {
    on = true;
    const first = await add({ newTopic: 'Garden shed' }, 'the-request');
    expect(first.topic).not.toBe(first.id);
    on = false;
    await r.restart();
    expect(await add({ newTopic: 'Garden shed' }, 'the-request')).toEqual(first);
    expect(await topicCount()).toBe(1);
  });

  test('a topic that exists keeps the link, and is open again if it was archived', async () => {
    const shed = await makeTopic();
    await r.rig.db().mutate({
      request: { caller: 'test', requestId: rid(), digest: 'x', result: '{}' },
      statements: [{ sql: "UPDATE asks SET state = 'archived' WHERE id = ?", params: [Number(shed.id.slice(1))] }],
    });
    const made = await add({ topic: shed.id });
    expect(made.topic).toBe(shed.id);
    expect((await r.topics.readTopic(shed.id as never, { existing: false }))?.state).toBe('open');
  });

  test('one that names a page of a topic needs that topic', async () => {
    expect(why(await post('/v1/agendas', { item: item({ tabs: [{ id: 'p', 'from-topic': 'plan' }] }) }))).toContain(
      'needs `topic: T12`',
    );
  });

  test('a ferret\u2019s second item of the same words is refused with the first, unless it says why it is another; so is another ferret\u2019s', async () => {
    // These routes are made without the near check: the service is asked as the daemon's own routes ask it.
    const make = (by: string, over: object = {}) =>
      r.topics.createItem('asks', { item: item(), ...over } as never, { requestId: rid(), by }, { near: true });
    const [first, second] = await Promise.allSettled([make(LEAD), make(LEAD)]);
    expect([first?.status, second?.status].sort()).toEqual(['fulfilled', 'rejected']);
    const made = (first as PromiseFulfilledResult<Made>).value;
    expect(String((second as PromiseRejectedResult).reason)).toContain(`This looks like ^${made.id}`);
    expect((await make(LEAD, { newItem: { reason: 'the other shed' } })).id).not.toBe(made.id);
    await expect(make('f-other')).rejects.toThrow(`--same-as ${made.id} --reason`);
    expect((await make('f-other', { newItem: { reason: 'the shed of the neighbour' } })).id).not.toBe(made.id);
    await expect(
      r.topics.createAgenda('asks', { agenda: plain(), urgency: 1 } as never, { requestId: rid(), by: LEAD }),
    ).resolves.toBeDefined();
    await expect(
      r.topics.createAgenda('asks', { agenda: plain(), urgency: 1 } as never, { requestId: rid(), by: LEAD }),
    ).rejects.toThrow('This looks like');
  });
});

describe('while topics are on a new item still names one', () => {
  beforeEach(() => {
    on = true;
  });
  test('an item, a plain agenda and a ferret\u2019s Request are refused with the sentence that says how; nothing is made', async () => {
    expect(why(await post('/v1/agendas', { item: item() }))).toContain('or make one with it: `newTopic:');
    expect(why(await post('/v1/agendas', { item: item() }, human))).toContain('name the topic');
    expect(why(await post('/v1/agendas', { agenda: plain() }))).toContain('name the topic this agenda is on');
    expect(await topicCount()).toBe(0);
  });
  test('a ferret\u2019s Request with none does not join an open one either', async () => {
    const shed = await makeTopic();
    const request = {
      place: 'inbox',
      expiresAt: r.iso(minutes(10)),
      default: 'deny',
      problemKey: 'npm',
      yes: ['allow'],
    };
    const asked = plain({ rounds: [CHOICE] });
    good(await post('/v1/agendas', { agenda: { ...asked, topic: shed.id }, request }));
    expect(why(await post('/v1/agendas', { agenda: asked, request }))).toContain('name the topic this agenda is on');
    on = false;
    expect(good(await post('/v1/agendas', { agenda: asked, request }))).toMatchObject({ joined: true });
  });
});

describe('rewriting', () => {
  test('the same words are no change, with its own id, with no topic, on and off: the hash holds the id it was stored with', async () => {
    const made = await add();
    const agenda = good(await post('/v1/agendas', { agenda: plain() })) as Made;
    for (const state of [false, true]) {
      on = state;
      for (const named of [{}, { topic: made.id }])
        expect(good(await put(made.id, { etag: made.etag, item: item(named) }))).toEqual({
          etag: made.etag,
          changed: false,
        } as never);
      for (const named of [{}, { topic: agenda.id }])
        expect(good(await put(agenda.id, { etag: agenda.etag, agenda: plain(named) }))).toEqual({
          etag: agenda.etag,
          changed: false,
        } as never);
    }
  });

  test('new words are written, his tick stays, and it is still on none', async () => {
    const made = await add();
    good(
      await r.send('PUT', `/v1/agendas/${made.id}/ticks`, human, {
        round: 1,
        step: 'level',
        text: 'Check the base',
        done: true,
      }),
    );
    on = true;
    expect(good(await put(made.id, { etag: made.etag, item: item({ where: 'The base is wet.' }) }))).toMatchObject({
      changed: true,
    });
    const back = await read(made.id);
    expect([back.topic, back.agenda.whereWeAre, Object.keys(back.page.ticks.done)]).toEqual([
      made.id,
      'The base is wet.\n\nTick them as you finish.',
      ['level'],
    ]);
  });

  test('it never moves onto a topic', async () => {
    const shed = await makeTopic();
    const made = await add();
    expect(why(await put(made.id, { etag: made.etag, item: item({ topic: shed.id }) }))).toContain('cannot change');
    on = true;
    expect(why(await put(made.id, { etag: made.etag, item: item({ newTopic: 'Another' }) }))).toContain(
      'never moves to another',
    );
  });

  test('an item on a topic: off, the file may leave the topic out and it stays; on, it names it as before', async () => {
    const shed = await makeTopic();
    on = true;
    const made = await add({ topic: shed.id });
    const agenda = good(await post('/v1/agendas', { agenda: plain({ topic: shed.id }) })) as Made;
    expect(why(await put(made.id, { etag: made.etag, item: item() }))).toContain('names the topic it is on');
    expect(why(await put(agenda.id, { etag: agenda.etag, agenda: plain() }))).toContain('name the topic');
    on = false;
    expect(
      good(await put(made.id, { etag: made.etag, item: item({ newTopic: 'Garden shed', where: 'Wet.' }) })),
    ).toMatchObject({ changed: true });
    expect(good(await put(agenda.id, { etag: agenda.etag, agenda: plain({ whereWeAre: 'Wet.' }) }))).toMatchObject({
      changed: true,
    });
    expect([(await read(made.id)).topic, (await read(agenda.id)).topic]).toEqual([shed.id, shed.id]);
    expect(why(await put(made.id, { etag: made.etag, item: item({ topic: agenda.id }) }))).toContain('cannot change');
  });

  test('after his answer the next round opens it again, and a result finishes it', async () => {
    const made = await add({ type: 'got-it', steps: undefined });
    good(await post(`/v1/agendas/${made.id}/answer`, { etag: made.etag, reply: { type: 'got-it' } }, human));
    const answered = await read(made.id);
    expect(answered.state).toBe('answered');
    good(await put(made.id, { etag: answered.etag, item: item({ title: 'Two jobs on the roof' }) }));
    expect((await read(made.id)).state).toBe('open');
    expect(await r.topics.finishAgenda(made.id as never, 'The roof is on.', { requestId: rid(), by: LEAD })).toEqual({
      finished: true,
    });
    expect((await read(made.id)).topic).toBe(made.id);
  });
});

describe('it is an item, never a topic', () => {
  test('it reads as no topic, nothing can be put on it, and no pass that archives topics sees it', async () => {
    const made = await add();
    // With topics on again: while they are off nothing is archived at all.
    on = true;
    expect(await r.topics.readTopic(made.id as never, { existing: true })).toBeUndefined();
    expect(await r.topics.isTopic(made.id)).toBe(false);
    expect(await r.topics.archiveTopic(made.id, r.iso(minutes(60)))).toBe('gone');
    expect(await r.topics.dueTopics(r.iso(minutes(60)), 10)).toEqual([]);
    expect(why(await post('/v1/agendas', { item: item({ topic: made.id }) }))).toContain('is not a topic');
  });
});

describe('a Request while topics are off', () => {
  const raise = (id: string, over: object = {}) =>
    r.requests.raise(
      'warden',
      {
        title: 'Allow npm publish?',
        premise: 'api-fix wants to run npm publish.',
        round: CHOICE,
        request: { expiresAt: '2026-12-18T12:10:00.000Z', default: 'deny', problemKey: 'npm', yes: ['allow'] },
        ...over,
      } as never,
      { requestId: id },
    );

  test('is on none, and is listed with its own id', async () => {
    const made = await raise('raise-1');
    expect(made.joined).toBe(false);
    expect((await r.requests.list()).map(row => [row.id, row.topic])).toEqual([[made.id, made.id]]);
    expect(await topicCount()).toBe(0);
  });

  test('raised twice under one id it is the same one, whichever way topics were switched between (never "already used")', async () => {
    const off = await raise('raise-1');
    expect(await raise('raise-1')).toEqual(off);
    on = true;
    await r.restart();
    expect(await raise('raise-1')).toEqual(off);
    // With topics on a Request makes none either: it is on its own id.
    const whileOn = await raise('raise-2', {
      request: { expiresAt: '2026-12-18T12:10:00.000Z', default: 'deny', problemKey: 'disk', yes: ['allow'] },
    });
    expect((await read(whileOn.id)).topic).toBe(whileOn.id);
    on = false;
    await r.restart();
    expect(
      await raise('raise-2', {
        request: { expiresAt: '2026-12-18T12:10:00.000Z', default: 'deny', problemKey: 'disk', yes: ['allow'] },
      }),
    ).toEqual(whileOn);
    expect(await topicCount()).toBe(0);
  });

  test('one an older build made on a topic of its own is found again there by a repeat, and its topic is an ordinary topic in the list', async () => {
    on = true;
    const topic = await r.topics.createTopic(
      'kernel',
      { topic: { title: 'Allow npm publish?', premise: 'P', context: '', tabs: [] }, urgency: 2 },
      { requestId: 'old-topic' },
    );
    const old = await r.requests.raise(
      'kernel',
      {
        title: 'Allow npm publish?',
        premise: 'api-fix wants to run npm publish.',
        topic: topic.id,
        round: CHOICE,
        request: { expiresAt: '2026-12-18T12:10:00.000Z', default: 'deny', problemKey: 'npm', yes: ['allow'] },
      } as never,
      { requestId: 'old-1' },
    );
    const again = await r.requests.raise(
      'kernel',
      {
        title: 'Allow npm publish?',
        premise: 'api-fix wants to run npm publish.',
        round: CHOICE,
        request: { expiresAt: '2026-12-18T12:10:00.000Z', default: 'deny', problemKey: 'npm', yes: ['allow'] },
      } as never,
      { requestId: 'new-1' },
    );
    expect([again.id, again.joined]).toEqual([old.id, true]);
    expect((await read(old.id)).topic).toBe(topic.id);
    const mine = await r.topics.createTopic(
      'warden',
      { topic: { title: 'The roof', premise: 'P', context: '', tabs: [] }, urgency: 1 },
      { requestId: 'his-topic' },
    );
    expect((await r.topics.topics('asks', {})).rows.map(row => row.id).sort()).toEqual([mine.id, topic.id].sort());
  });

  test('a second raiser joins the open one across the switch, both ways, and its own repeat finds the join', async () => {
    const made = await raise('raise-1');
    on = true;
    const joined = await raise('raise-2', { waiting: 'f-second' });
    expect([joined.id, joined.joined]).toEqual([made.id, true]);
    expect(await raise('raise-2', { waiting: 'f-second' })).toEqual(joined);
    on = false;
    expect(await raise('raise-2', { waiting: 'f-second' })).toEqual(joined);
    expect(await topicCount()).toBe(0);
  });

  test('its expiry and its end are what they always were', async () => {
    const made = await raise('raise-1');
    r.at += minutes(11);
    expect(await r.requests.expireDue()).toBe(1);
    expect((await read(made.id)).request.expired).toBeDefined();
    const next = await raise('raise-2', {
      round: GOT_IT,
      request: { expiresAt: 'never', default: 'wait-for-reset', cause: 'disk-full', problemKey: 'disk' },
    });
    expect(await r.requests.end('warden', next.id, 'reset', { requestId: rid() })).toEqual({ ended: true });
  });
});

describe('a one-off and a plugin\u2019s question', () => {
  const code = { key: 'code:1', title: 'Sign in', premise: 'A code is waiting.', after: 'It signs in.' };
  test('a one-off is the item alone, made once across the switch', async () => {
    const made = await r.topics.oneOff('vault', code);
    expect(made.topic).toBe(made.agenda);
    on = true;
    expect(await r.topics.oneOff('vault', code)).toEqual(made);
    expect(await topicCount()).toBe(0);
    const other = await r.topics.oneOff('vault', { ...code, key: 'code:2' });
    expect(other.topic).not.toBe(other.agenda);
  });
  test('a plugin\u2019s question with no topic is made whether topics are on or off, once per key', async () => {
    const ask = (key: string) =>
      r.topics.raiseAgenda('board', { agenda: plain() } as never, { requestId: `raise-${key}`, raiseKey: key });
    const off = await ask('plan:1');
    on = true;
    expect(await ask('plan:1')).toBe(off);
    const second = await ask('plan:2');
    expect((await read(second)).topic).toBe(second);
  });
  test('but one a plugin raises in a ferret\u2019s name is a ferret\u2019s: refused while they are on', async () => {
    on = true;
    const asked = r.topics.raiseAgenda('asks', { agenda: plain() } as never, {
      requestId: rid(),
      raiseKey: 'x',
      by: LEAD,
    });
    await expect(asked).rejects.toBeInstanceOf(AskRefusedError);
  });
});
