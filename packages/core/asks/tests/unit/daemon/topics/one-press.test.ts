/** One press for one plan, over the real store: an item that shows a waiting plan and asks "Build it?" beside it keeps the buttons of the plan alone. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { type AskId, itemOfRead } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../routes/support.ts';

const WREN = 'f-wren';
let rig: AsksRig;
let topics: TopicsService;
const now = (): Instant => '2026-12-30T12:00:00.000Z' as Instant;
beforeEach(async () => {
  rig = await asksRig({ now });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
});
afterEach(async () => await rig.dispose());

const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });
const option = (id: string, label: string) => ({ id, label });
/** The Board asks for the yes to the plan of `task`. */
const plan = async (task = 'F1', kind = 'spec') =>
  await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: `Approve the ${kind}: ${task}`,
        premise: 'The search starts after three letters.',
        context: '',
        whereWeAre: 'Nothing is built yet.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [option('approve', 'Approve'), option('not-now', 'Not now')],
              recommended: 'approve',
              why: 'Approve only if it is what you want.',
            },
            after: 'Work starts.',
          },
        ],
        links: { tasks: [task], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey: `board.${kind}:${task}:v1`, onItemOnly: true },
    WREN,
  );
const showing = (...tasks: string[]) => tasks.map(task => ({ id: task.toLowerCase(), 'from-work': 'spec', task }));
const NOW = 'The search asks the server for every letter, so it is slow on a phone.';
const item = (over: Record<string, unknown> = {}) => ({
  title: 'The search is slow',
  type: 'choice',
  now: `${NOW}\n\nPick whether I change it.`,
  options: [{ label: 'Build it', detail: 'About an hour, and the shop stays open.' }, { label: 'No' }],
  recommended: 'Build it',
  why: 'It is the smallest change that helps.',
  tabs: showing('F1'),
  after: 'Then it is built.',
  ...over,
});
const write = async (over: Record<string, unknown> = {}): Promise<AskId> =>
  (await topics.createItem('asks', { item: item(over) } as never, meta(WREN), { near: false, topicsOff: true })).id;
const read = async (id: AskId) => {
  const found = await topics.readAgenda(id, { existing: false });
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};
const asks = async (id: AskId) => (await read(id)).action.type;
const answer = async (id: AskId, reply: object) =>
  await topics.answerAgenda('asks', id, { etag: (await read(id)).etag, reply } as never, meta('device:phone'));

describe('the item shows the plan and asks nothing but "Build it" or a no', () => {
  test('the plan comes after the item: its question goes at once, nothing the ferret wrote is lost, and one press ends it', async () => {
    const id = await write();
    expect(await asks(id)).toBe('choice');
    const question = await plan();
    const after = await read(id);
    expect([after.action.type, after.state, after.waiting]).toEqual(['got-it', 'open', 'owner']);
    expect(after.hung?.map(act => [act.id, act.state])).toEqual([[question, 'open']]);
    const file = itemOfRead({ id, topic: after.topic, agenda: after.agenda, page: after.page as never });
    expect(file.now).toBe(`${NOW}\n\nRead the plan in its tab. Approve starts the work, Not now leaves it.`);
    expect(file.tabs).toEqual([
      ...showing('F1'),
      {
        id: 'why-build-it',
        title: 'Why build it',
        body: 'Pick whether I change it.\n\nIt is the smallest change that helps.\n\n- **Build it:** About an hour, and the shop stays open.',
      },
    ] as never);
    await answer(question, { type: 'choice', choice: 'approve' });
    const end = await read(id);
    expect([end.waiting, end.hung?.[0]?.ended?.said]).toEqual(['ferret', 'yes']);
  });
  test('an item of before the update, or written while nobody looked: the next look does it, once', async () => {
    await plan();
    const id = await write({
      options: [{ label: 'Build this' }, { label: 'Not now' }, { label: 'Change it' }],
      recommended: 'Not now',
    });
    expect(await asks(id)).toBe('choice');
    await topics.onePressAll();
    const { etag } = await read(id);
    expect(await asks(id)).toBe('got-it');
    await topics.onePressAll();
    expect((await read(id)).etag).toBe(etag);
  });
  test('by the door of its ferret, new or written again: the answer says it, with the etag that stands now', async () => {
    await plan();
    const send = async (method: string, path: string, body: object) => {
      const reply = await routeDispatcher(topicRoutes(topics, undefined, false))({
        ...{ method, path, query: [], body: JSON.stringify(body) },
        headers: { ...agentIn(WREN), 'x-fy-request-id': crypto.randomUUID() } as never,
      });
      expect(reply.status).toBe(200);
      return jsonBody(reply) as { readonly id: AskId; readonly etag: string; readonly hint?: string };
    };
    const { topic: _none, ...file } = { topic: undefined, ...item() };
    const topic = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'The shop', premise: 'A quick shop.', context: '', tabs: [] }, urgency: 1 } as never,
        meta(WREN),
      )
    ).id;
    const made = await send('POST', '/v1/agendas', { item: { ...file, topic } });
    expect(made.etag).toBe((await read(made.id)).etag);
    expect(made.hint).toContain('asks nothing of its own any more');
    expect(made.hint).toContain(`fy agenda show ${made.id} --yaml`);
    const again = await send('PUT', `/v1/agendas/${made.id}`, {
      etag: made.etag,
      item: { ...file, topic, tabs: 'not-needed', links: { tasks: ['F1'], artifacts: [] } },
    });
    expect([await asks(made.id), again.etag]).toEqual(['choice', (await read(made.id)).etag]);
    expect(again.hint).toContain('write the item again as `type: got-it`');
  });
});

test.each(['Yes build it', 'Build that', 'Build it!', 'build this'])(
  'the label "%s" is the same question',
  async label => {
    await plan();
    const id = await write({ options: [{ label }, { label: 'No, thanks' }], recommended: label });
    await topics.onePressAll();
    expect((await read(id)).action.type).toBe('got-it');
  },
);

test('"Build later" is another question: it stays, and nothing is said', async () => {
  await plan();
  const id = await write({ options: [{ label: 'Build later' }, { label: 'No' }], recommended: 'Build later' });
  expect(await topics.onePress(id)).toEqual({});
  expect((await read(id)).action.type).toBe('choice');
});

describe('in doubt the question stays, and its ferret is told', () => {
  const kept: readonly (readonly [string, Record<string, unknown>])[] = [
    ['it only names the task', { tabs: 'not-needed', links: { tasks: ['F1'], artifacts: [] } }],
    ['the tab is the one a read adds', { tabs: [{ id: 'spec-f1', 'from-work': 'spec', task: 'F1' }] }],
    ['another answer', { options: [{ label: 'Build it' }, { label: 'With a list' }] }],
    ['money', { options: [{ label: 'Build it', detail: 'It costs 20 dollars a month.' }, { label: 'No' }] }],
    ['money, a paragraph higher', { now: `${NOW} It costs 20 dollars a month.\n\nPick whether I change it.` }],
    ['going public', { now: `${NOW}\n\nPick whether it goes live today.` }],
    ['a sign-in', { why: 'I need your sign-in at the shop for it.' }],
    ['no room for its reasons', { tabs: [...showing('F1'), { id: 'why-build-it', title: 'Mine', body: 'Words.' }] }],
  ];
  for (const [why, over] of kept)
    test(why, async () => {
      const id = await write(over);
      await plan();
      const { etag } = await read(id);
      const said = await topics.onePress(id);
      expect([await asks(id), said.etag, (await read(id)).etag]).toEqual(['choice', undefined, etag]);
      expect(said.hint).toContain('asks "Build it" of its own beside the Approve of the plan of &F1');
    });
  test('two plans on it: which one is meant is not known', async () => {
    const id = await write({ tabs: showing('F1', 'F2') });
    await plan();
    await plan('F2');
    expect([await asks(id), (await topics.onePress(id)).hint]).toEqual(['choice', expect.stringContaining('&F1')]);
  });
  test('another question, no plan, or a design: nothing is said', async () => {
    const id = await write({ options: [{ label: 'A map' }, { label: 'A list' }], recommended: 'A map' });
    const alone = await write({ title: 'The door is red', tabs: showing('F3') });
    const drawn = await write({ title: 'The page is wide', tabs: [{ id: 'd', 'from-work': 'design', task: 'F4' }] });
    await plan();
    await plan('F4', 'design');
    for (const each of [id, alone, drawn])
      expect([await asks(each), await topics.onePress(each)]).toEqual(['choice', {}]);
  });
});

test('another item was joined into it, or stands beside it: its question stays, and the Undo gives both back as they were', async () => {
  const id = await write();
  const told = await write({
    title: 'The door is red',
    type: 'got-it',
    now: 'The door was painted.',
    options: undefined,
    recommended: undefined,
    why: undefined,
    tabs: 'not-needed',
  });
  const waits = await write({
    title: 'The roof leaks',
    options: [{ label: 'A map' }, { label: 'A list' }],
    recommended: 'A map',
    tabs: 'not-needed',
  });
  const before = [await read(told), await read(waits)].map(each => JSON.stringify([each.agenda, each.page]));
  await topics.joinItems('host', id, { from: [told, waits], why: 'one thing' } as never);
  await plan();
  await topics.onePressAll();
  expect([await asks(id), (await topics.onePress(id)).hint]).toEqual(['choice', expect.stringContaining('&F1')]);
  await topics.unjoinItem('host', told);
  await topics.unjoinItem('host', waits);
  expect([await read(told), await read(waits)].map(each => JSON.stringify([each.agenda, each.page]))).toEqual(before);
  await topics.onePressAll();
  expect(await asks(id)).toBe('got-it');
});

const NEED = 'Read the plan in its tab. Approve starts the work, Not now leaves it.';
const fileOf = async (id: AskId) => {
  const { topic, agenda, page } = await read(id);
  return itemOfRead({ id, topic, agenda, page: page as never });
};
/** What an older program, or a broken disk, left of an item. */
const left = async (id: AskId, set: string) =>
  await rig.db().mutate({
    request: { caller: 'old', requestId: crypto.randomUUID(), digest: 'x', result: '{}' },
    statements: [
      {
        sql: `UPDATE ask_objects SET body_json = json_set(body_json, ${set}) WHERE ask_id = ?`,
        params: [Number(id.slice(1))],
      },
    ],
  });

test('the last paragraph moves into the tab whole; where it is a table, nothing is taken away', async () => {
  const says = 'It takes two evenings, and the shed is closed so long. Shall I do it?';
  const [one, two] = [
    await write({ now: `${NOW}\n\n${says}` }),
    await write({ title: 'The door is red', tabs: showing('F2') }),
  ];
  const table = '| Day | Hours |\n| --- | --- |\n| Monday | 2 |';
  await left(two, `'$.whereWeAre', '${NOW}\n\n${table}'`);
  await plan();
  await plan('F2');
  const [first, second] = [await fileOf(one), await fileOf(two)];
  expect(first.now).toBe(`${NOW}\n\n${NEED}`);
  expect(JSON.stringify(first.tabs)).toContain(says);
  expect([second.type, second.now]).toEqual(['got-it', `${NOW}\n\n${table}\n\n${NEED}`]);
});

test('an item that would not fit, or that does not read, stays as it is and holds up no other', async () => {
  await plan();
  await plan('F2');
  await plan('F3');
  const good = await write();
  const long = await write({
    title: 'The door is red',
    tabs: showing('F2'),
    now: `${'word '.repeat(476)}end.\n\nPick one.`,
  });
  const broken = await write({ title: 'The roof leaks', tabs: showing('F3') });
  await left(broken, `'$.page.tabs', 7, '$.page.was', json('{"fromWork":"spec"}')`);
  const { etag } = await read(long);
  expect(await topics.onePressAll()).toEqual([expect.stringContaining(`${broken}: `)]);
  expect(await asks(good)).toBe('got-it');
  expect([await asks(long), (await read(long)).etag]).toEqual(['choice', etag]);
  expect((await topics.onePress(long)).hint).toContain('&F2');
});

test('the item was given back to its ferret with a question: the clock does not answer for it, and the button rests', async () => {
  await plan();
  const id = await write();
  // No button of today does this: it is what `needs-info` leaves, set by hand.
  const question = String((await read(id)).hung?.[0]?.id);
  await rig.db().mutate({
    request: { caller: 'old', requestId: crypto.randomUUID(), digest: 'x', result: '{}' },
    statements: [
      { sql: "UPDATE asks SET waiting = 'ferret' WHERE id = ?", params: [Number(id.slice(1))] },
      {
        sql: "INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('#rests', ?, ?)",
        params: [question.slice(1), Number(question.slice(1))],
      },
    ],
  });
  const { etag, waiting } = await read(id);
  expect(waiting).toBe('ferret');
  await topics.onePressAll();
  await topics.onePressAll();
  const after = await read(id);
  expect([after.etag, after.action.type, after.hung?.[0]?.state]).toEqual([etag, 'choice', 'resting']);
});

test('the plan ends without a word of the owner: the item leaves their list and is its ferret’s again', async () => {
  const id = await write();
  const question = await plan();
  const inbox = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(row => row.id);
  expect(await inbox()).toEqual([id]);
  await rig.service().close('board', question, { reason: 'superseded' }, meta());
  expect([await inbox(), (await read(id)).waiting]).toEqual([[], 'ferret']);
});

test('the task went into another one: the plan of that one waits, the tab names the old number, so the question stays', async () => {
  const id = await write({ links: { tasks: ['F1', 'F2'], artifacts: [] } });
  await plan('F2');
  expect((await read(id)).hung?.map(act => act.thing)).toEqual(['F2']);
  expect([await asks(id), (await topics.onePress(id)).hint]).toEqual([
    'choice',
    expect.stringContaining('the plan of &F2'),
  ]);
});

test('a press on its way when the question goes is refused as old, says no yes to the plan, and its words are the owner’s still', async () => {
  const id = await write();
  const { etag } = await read(id);
  const question = await plan();
  expect(await asks(id)).toBe('got-it');
  const late = topics.answerAgenda(
    'asks',
    id,
    { etag, reply: { type: 'choice', choice: 'build-it', text: 'with a list' } } as never,
    meta('device:phone'),
  );
  expect(await late.catch((error: { code?: string }) => error.code)).toBe('ask_changed');
  expect([(await read(question)).state, (await read(id)).hung?.[0]?.state]).toEqual(['open', 'open']);
  await answer(id, { type: 'words', text: 'with a list' });
  expect((await read(id)).agenda.rounds.at(-1)?.reply?.answer.text).toBe('with a list');
});

test('never the other way: "Build it" pressed first leaves the plan waiting', async () => {
  const id = await write({ tabs: 'not-needed', links: { tasks: ['F1'], artifacts: [] } });
  const question = await plan();
  await answer(id, { type: 'choice', choice: 'build-it' });
  expect((await read(question)).state).toBe('open');
});

test('an answer that comes in between wins, and what breaks takes no plan back', async () => {
  let first: () => Promise<unknown> = async () => undefined;
  const asksService = new Proxy(rig.service(), {
    get: (target, name) => {
      const value = Reflect.get(target, name) as unknown;
      if (name === 'exclusive')
        return async (...args: Parameters<typeof target.exclusive>) => {
          const before = first;
          first = async () => undefined;
          await before();
          return await target.exclusive(...args);
        };
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  const slow = new TopicsService({
    store: rig.store(),
    asks: asksService,
    clock: { now },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  await plan();
  const id = await write();
  first = async () => await answer(id, { type: 'choice', choice: 'no' });
  expect(await slow.onePress(id)).toEqual({});
  expect((await read(id)).state).toBe('answered');
  await plan('F2');
  const other = await write({ title: 'The door is red', tabs: showing('F2') });
  const broken = async () => {
    throw new Error('the disk is full');
  };
  first = broken;
  expect(await slow.onePress(other).catch((error: Error) => error.message)).toBe('the disk is full');
  expect(await asks(other)).toBe('choice');
});
