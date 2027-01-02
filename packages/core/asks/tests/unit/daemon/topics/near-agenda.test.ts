import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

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
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const GOT_IT = { action: { type: 'got-it' }, after: 'Nothing else.' };
const CHOICE = {
  action: {
    type: 'choice',
    options: [
      { id: 'one', label: 'Small' },
      { id: 'two', label: 'Large' },
    ],
    recommended: 'one',
    why: 'It is cheaper.',
  },
  after: 'It is set.',
};
const agenda = (topic: string, title: string, over: Record<string, unknown> = {}) => ({
  title,
  topic,
  premise: 'Why it matters.',
  context: 'Some context.',
  whereWeAre: 'Where we are.',
  rounds: [GOT_IT],
  links: { tasks: [], artifacts: [] },
  ...over,
});
const topicOf = async (who: object, title: string) =>
  (
    jsonBody(
      await send('POST', '/v1/topics', who, { topic: { title, premise: 'P', tabs: [] }, newItem: { reason: 'x' } }),
    ) as { id: string }
  ).id;

describe('topic agenda new and put carry the same checks as add and put', () => {
  test('a ferret’s agenda that repeats its own open one goes onto it; one that only looks like it, --new and the owner’s are made', async () => {
    const lead = agentIn('f-ag-1');
    const topic = await topicOf(lead, 'Relay work');
    const add = async (who: object, title: string, more: object = {}) => {
      const made = await send('POST', '/v1/agendas', who, {
        agenda: agenda(topic, title, { rounds: [CHOICE] }),
        ...more,
      });
      expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
      return jsonBody(made) as { id: string; existing?: true; hint?: string };
    };
    const first = await add(lead, 'Pick the relay plan');
    const again = await add(lead, 'Pick the relay plan');
    expect(again).toMatchObject({ id: first.id, existing: true, hint: expect.stringContaining(`^${first.id} `) });
    const others = [
      await add(lead, 'Which relay plan should we pick?'),
      await add(lead, 'Pick the relay plan', { newItem: { reason: 'this one is for Asia' } }),
      await add(human, 'Pick the relay plan'),
    ];
    expect(new Set([first, ...others].map(each => each.id)).size).toBe(4);
  });

  test('a ferret’s put is written whatever it left as it was, with or without a word about it', async () => {
    const lead = agentIn('f-ag-2');
    const topic = await topicOf(lead, 'Key work');
    const made = jsonBody(
      await send('POST', '/v1/agendas', lead, { agenda: agenda(topic, 'Rotate the key', { rounds: [CHOICE] }) }),
    ) as { id: string };
    const read = async () =>
      jsonBody(await send('GET', `/v1/agendas/${made.id}`, human)) as { etag: string; agenda: Record<string, unknown> };
    for (const [who, premise, stillTrue] of [
      [lead, 'A new reason.', undefined],
      [lead, 'A newer reason.', ['context', 'whereWeAre', 'options', 'recommendation']],
      [human, 'Owner words.', undefined],
    ] as const) {
      const now = await read();
      const rounds = (now.agenda.rounds as Record<string, unknown>[]).map(({ reply: _reply, ...round }) => round);
      const { state: _state, ...body } = { ...now.agenda, premise, rounds } as Record<string, unknown>;
      const put = await send('PUT', `/v1/agendas/${made.id}`, who, { etag: now.etag, agenda: body, stillTrue });
      expect([put.status, put.status === 200 ? '' : put.body]).toEqual([200, '']);
      expect((await read()).agenda).toMatchObject({ premise, context: 'Some context.', whereWeAre: 'Where we are.' });
    }
  });
});

describe('one yes never stands for two questions', () => {
  const question = (over: Record<string, unknown> = {}) => ({
    type: 'choice',
    title: 'May I merge this?',
    overview: [{ label: 'Context', text: 'It waits since noon.' }],
    now: 'Pull request 5143 cures the shop page on phones.\n\nSay whether I merge it.',
    tabs: [{ id: 'plan', title: 'Plan', body: 'Merge, then look.' }],
    options: [{ label: 'Yes' }, { label: 'No', detail: 'It waits.' }],
    recommended: 'Yes',
    why: 'It is ready.',
    after: 'It is merged.',
    ...over,
  });
  let run = 0;
  const asker = () => {
    run += 1;
    return agentIn(`f-two-${String(run)}`);
  };
  const post = async (who: object, body: object) => {
    const made = await send('POST', '/v1/agendas', who, body);
    expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
    return jsonBody(made) as { id: string; existing?: true; hint?: string };
  };

  test.each([
    ['another text', { now: 'Pull request 5200 deletes the old orders table.\n\nSay whether I merge it.' }],
    ['another box', { overview: [{ label: 'Context', text: 'It waits since yesterday.' }] }],
    [
      'a box more',
      {
        overview: [
          { label: 'Context', text: 'It waits since noon.' },
          { label: 'Cost', text: 'None.' },
        ],
      },
    ],
    ['another answer', { options: [{ label: 'Yes' }, { label: 'Delete all' }] }],
    ['another detail of an answer', { options: [{ label: 'Yes' }, { label: 'No', detail: 'It is thrown away.' }] }],
    ['another tab', { tabs: [{ id: 'plan', title: 'Plan', body: 'Merge, then delete.' }] }],
    ['another thing that follows', { after: 'The table is gone.' }],
    ['another task', { links: { tasks: ['F12'], artifacts: [] } }],
  ])('the same title with %s is a second item, and the ferret is told of the first', async (_name, over) => {
    const who = asker();
    const first = await post(who, { item: question() });
    const second = await post(who, { item: question(over) });
    expect([second.id === first.id, second.existing]).toEqual([false, undefined]);
    expect(second.hint).toContain(`${first.id} «May I merge this?»`);
  });

  test('the same title and text with other steps, other fields or other sections is a second item', async () => {
    const bare = { options: undefined, recommended: undefined, why: undefined };
    const step = (text: string) => ({ ...bare, type: 'todo', steps: [{ id: 's', text }] });
    const field = (label: string) => ({ ...bare, type: 'form', fields: [{ id: 'f', type: 'text', label }] });
    const section = (body: string) => ({
      ...bare,
      type: 'long-form',
      sections: [{ id: 'one', title: 'One', body, field: { type: 'text', label: 'How many?' } }],
    });
    for (const shape of [step, field, section]) {
      const who = asker();
      const first = await post(who, { item: question(shape('The red one')) });
      expect((await post(who, { item: question(shape('The blue one')) })).id).not.toBe(first.id);
      expect((await post(who, { item: question(shape('The red one')) })).id).toBe(first.id);
    }
  });

  test('the very same goes onto the first, also past a newer one that only looks like it, and with another pick', async () => {
    const who = asker();
    const first = await post(who, { item: question() });
    const other = await post(who, { item: question({ now: 'Another one.\n\nSay whether I merge it.' }) });
    expect(other.id).not.toBe(first.id);
    const again = await post(who, { item: question({ recommended: 'No', why: 'It is late.' }) });
    expect(again).toMatchObject({ id: first.id, existing: true });
    expect(again.hint).toContain('fy agenda merge --undo A');
    // The owner still reads the first pick: never silently.
    expect(again.hint).toContain(
      `still reads your pick «Yes» and its reason, not the new one: fy agenda show ${first.id} --yaml`,
    );
    // And once more, with the tab the join put there.
    const same = await post(who, { item: question() });
    expect(same).toMatchObject({ id: first.id, existing: true });
    expect(same.hint).not.toContain('still reads');
  });

  test('on another topic it is a second item; one answered already is refused under a new topic too, and no topic is made', async () => {
    const who = asker();
    const [one, two] = [await topicOf(who, 'The shop page'), await topicOf(who, 'Old orders')];
    const first = await post(who, { item: question({ topic: one }) });
    expect((await post(who, { item: question({ topic: two }) })).id).not.toBe(first.id);

    const asked = asker();
    const { id } = await post(asked, { item: question() });
    const { etag } = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
    const reply = { type: 'choice', choice: 'yes' };
    expect((await send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply })).status).toBe(200);
    const again = await send('POST', '/v1/agendas', asked, { item: question({ newTopic: 'Merges of today' }) });
    expect(again.status).toBe(400);
    expect(JSON.stringify(jsonBody(await send('GET', '/v1/topics', human)))).not.toContain('Merges of today');
  });

  const answerYes = async (id: string) => {
    const { etag } = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
    const reply = { type: 'choice', choice: 'yes' };
    expect((await send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply })).status).toBe(200);
  };
  const refusedFor = async (who: object, item: object): Promise<string> => {
    const said = await send('POST', '/v1/agendas', who, { item });
    return said.status === 400 ? (jsonBody(said) as { error: string }).error : `${String(said.status)}`;
  };
  const NEXT = { now: 'Pull request 5200 deletes the old orders table.\n\nSay whether I merge it.' };

  test('a question that shares only its title with one the owner answered is asked; the very same is not, also after a result stands on it', async () => {
    const who = asker();
    const first = await post(who, { item: question() });
    await answerYes(first.id);
    const second = await post(who, { item: question(NEXT) });
    expect([second.id === first.id, second.existing]).toEqual([false, undefined]);
    expect(second.hint).toContain(`${second.id} looks like ^${first.id} «May I merge this?», which the owner answered`);
    expect(await refusedFor(who, question())).toStartWith(`The owner answered ^${first.id} «May I merge this?»`);
    // Another answer, tab, box or thing that follows is another question too: with its words of before it would pass for the old yes.
    for (const over of [
      { options: [{ label: 'Yes' }, { label: 'Delete all' }] },
      { tabs: [{ id: 'plan', title: 'Plan', body: 'Merge, then delete.' }] },
      { after: 'The table is gone.' },
    ])
      expect((await post(who, { item: question(over) })).id).not.toBe(first.id);

    const { etag } = jsonBody(await send('GET', `/v1/agendas/${first.id}`, human)) as { etag: string };
    const result = {
      title: 'May I merge this?',
      type: 'got-it',
      now: 'It is merged.',
      after: 'Nothing else.',
      ack: false,
    };
    const put = await send('PUT', `/v1/agendas/${first.id}`, who, { etag, item: result });
    expect([put.status, put.status === 200 ? '' : JSON.stringify(put.body)]).toEqual([200, '']);
    expect(await refusedFor(who, question())).toStartWith(`The owner answered ^${first.id} «May I merge this?»`);
  });

  test('of two answered ones with one title the refusal names the very same, not the newer', async () => {
    const who = asker();
    const first = await post(who, { item: question() });
    await answerYes(first.id);
    const second = await post(who, { item: question(NEXT) });
    await answerYes(second.id);
    expect(await refusedFor(who, question())).toStartWith(`The owner answered ^${first.id} `);
    expect(await refusedFor(who, question(NEXT))).toStartWith(`The owner answered ^${second.id} `);
  });

  test('one put away in a later round is the same question when it comes back, and what they answered in the round before it is not asked about', async () => {
    const who = asker();
    const two = { ...NEXT, title: 'Delete the old orders table?' };
    const first = await post(who, { item: question({}) });
    await answerYes(first.id);
    const { etag } = jsonBody(await send('GET', `/v1/agendas/${first.id}`, human)) as { etag: string };
    expect((await send('PUT', `/v1/agendas/${first.id}`, who, { etag, item: question(two) })).status).toBe(200);
    await rig
      .service()
      .close(
        'asks',
        first.id as never,
        { reason: 'dismissed' },
        { requestId: 'away-second-round', by: 'device:phone' },
      );

    expect(await refusedFor(who, question(two))).toStartWith(`The owner put ^${first.id} «${two.title}» away`);

    // Something else in it is another question.
    expect((await post(who, { item: question({ ...two, after: 'The table is gone.' }) })).id).not.toBe(first.id);
  });

  test('a second question they answered in their own words is not asked again, and another one is', async () => {
    const who = asker();
    const two = { ...NEXT, title: 'Delete the old orders table?' };
    const first = await post(who, { item: question({}) });
    await answerYes(first.id);
    const etagOf = async () => (jsonBody(await send('GET', `/v1/agendas/${first.id}`, human)) as { etag: string }).etag;
    const put = { etag: await etagOf(), item: question(two) };
    expect((await send('PUT', `/v1/agendas/${first.id}`, who, put)).status).toBe(200);
    const typed = { etag: await etagOf(), reply: { type: 'words', text: 'Keep it until Monday.' } };
    expect((await send('POST', `/v1/agendas/${first.id}/answer`, human, typed)).status).toBe(200);

    expect(await refusedFor(who, question(two))).toStartWith(`The owner answered ^${first.id} «${two.title}»`);
    // The same question with something else beside it: what they said is told once, and with a reason it is made.
    const more = { item: question({ ...two, after: 'The table is gone.' }) };
    expect(await refusedFor(who, more.item)).toContain('«Keep it until Monday.»');
    expect((await post(who, { ...more, newItem: { reason: 'It is Monday.' } })).id).not.toBe(first.id);
  });

  test('one put away as not needed comes back only with something else in it', async () => {
    const who = asker();
    const first = await post(who, { item: question() });
    await rig
      .service()
      .close('asks', first.id as never, { reason: 'dismissed' }, { requestId: 'away-two', by: 'device:phone' });
    expect(await refusedFor(who, question())).toStartWith(`The owner put ^${first.id} «May I merge this?» away`);
    // Title and first box turned round, with no new word, is what they did not want to be asked.
    const turned = { title: 'This: may I merge?', overview: [{ label: 'Context', text: 'Since noon it waits.' }] };
    expect(await refusedFor(who, question(turned))).toStartWith(`The owner put ^${first.id} «May I merge this?» away`);
    expect((await post(who, { item: question({ ...turned, ...NEXT }) })).id).not.toBe(first.id);
    expect((await post(who, { item: question(NEXT) })).id).not.toBe(first.id);
  });

  test.each(['need', 'basis', 'around'])(
    'an item of before that says more in its `%s` is another question',
    async part => {
      const who = asker();
      const first = await post(who, { item: question() });
      const done = await rig.store().commit({
        request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
        statements: [
          {
            sql: 'UPDATE ask_objects SET body_json = json_set(body_json, ?, ?) WHERE ask_id = ?',
            params: [`$.page.${part}`, 'Only the blue one.', Number(first.id.slice(1))],
          },
        ],
        changes: [],
      });
      expect(done.ok).toBe(true);
      expect((await post(who, { item: question() })).id).not.toBe(first.id);
    },
  );

  test('the same again in more haste goes onto the first, and the ferret is told that it stays as urgent as it was', async () => {
    const who = asker();
    const first = await post(who, { item: question({ urgency: 2 }) });
    const more = await post(who, { item: question({ urgency: 0 }) });
    expect(more).toMatchObject({ id: first.id, existing: true });
    expect(more.hint).toContain(
      `It keeps urgency 2 there, not 0: fy agenda show ${first.id} --yaml > f; change urgency to 0; fy agenda put ${first.id} --file f.`,
    );
    expect((await post(who, { item: question({ urgency: 3 }) })).hint).not.toContain('urgency');
  });

  test('a Request (an end, a default, a yes that carries something out) is always its own, before and after a plain one of the same words', async () => {
    const who = asker();
    const topic = await topicOf(who, 'Merges with an end');
    const words = { agenda: agenda(topic, 'Merge the relay change', { rounds: [CHOICE] }) };
    const ends = (minutes: number) => ({
      ...words,
      request: {
        expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
        default: 'deny',
        problemKey: `merge-${String(minutes)}`,
        yes: ['one'],
      },
    });
    const made = [await post(who, ends(30)), await post(who, words), await post(who, ends(60))];
    expect(new Set(made.map(each => each.id)).size).toBe(3);
    expect(made.map(each => each.existing)).toEqual([undefined, undefined, undefined]);
    expect(await post(who, words)).toMatchObject({ id: made[1]?.id, existing: true });
  });

  test('an agenda in the words of before: another text, context or answer is a second one', async () => {
    const who = asker();
    const topic = await topicOf(who, 'Relay words');
    const doc = (over: object = {}) => ({
      agenda: agenda(topic, 'Pick the relay words', { rounds: [CHOICE], ...over }),
    });
    const first = await post(who, doc());
    const others = [
      await post(who, doc({ whereWeAre: 'It is the one in Asia.' })),
      await post(who, doc({ context: 'Another context.' })),
      await post(who, doc({ rounds: [{ ...CHOICE, after: 'It is deleted.' }] })),
    ];
    expect(new Set([first, ...others].map(each => each.id)).size).toBe(4);
    expect((await post(who, doc())).id).toBe(first.id);
  });
});

describe('the reason is text like any other', () => {
  test('a reason the store cannot keep refuses the raise and makes no object', async () => {
    const lead = agentIn('f-ag-9');
    const topic = await topicOf(lead, 'Reason work');
    const refused = await send('POST', '/v1/agendas', lead, {
      agenda: agenda(topic, 'Bad reason'),
      newItem: { reason: 'bad \u0000 reason' },
    });
    expect(refused.status).toBe(400);
    const listed = JSON.stringify(jsonBody(await send('GET', '/v1/agendas', human)));
    expect(listed).not.toContain('Bad reason');
  });
});

describe('a question the machine raises by its own rule', () => {
  test('with its own reason it is made beside the first; without one the same question goes onto one that is open', async () => {
    const lead = agentIn('f-ag-split');
    const topic = await topicOf(lead, 'Big topic');
    const asked = agenda(topic, 'Pick the big plan', { rounds: [CHOICE] });
    const add = async (more: object = {}) =>
      (jsonBody(await send('POST', '/v1/agendas', lead, { agenda: asked, ...more })) as { id: string }).id;
    const first = await add();
    const split = await add({ newItem: { reason: 'split of A1 into “Small”' } });
    expect(split).not.toBe(first);
    // Both ask it now: it goes onto one of them, and no third is made.
    expect([first, split]).toContain(await add());
  });
});
