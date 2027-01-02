/**
 * The one door (plan number 4): an item is written through `POST /v1/agendas {item}` and `PUT /v1/agendas/:id {item, etag}`, projected to
 * the plain agenda the build before this one reads, and carries its `page` beside it. His ticks are his: owner only, no version, no turn.
 */
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { AgendaBodySchema } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { MAX_OPEN_PER_FERRET } from '../../../../daemon/lib/store/statements.ts';
import { itemTopicRequestId } from '../../../../daemon/lib/topics/item.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { FrozenAgendaBodySchema } from '../../../support/frozen/agenda-body-0cea98bb65.ts';
import { agentIn, device, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let checked: ReturnType<typeof routeDispatcher>;
const announced: string[] = [];

beforeEach(async () => {
  rig = await asksRig({ now: () => new Date().toISOString() });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => void announced.push(payload.ask) },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
  checked = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterEach(async () => await rig.dispose());

type Who = Parameters<typeof call>[0] extends infer R ? (R extends { headers?: infer H } ? H : never) : never;
const send = async (
  method: string,
  path: string,
  who: Who,
  body?: unknown,
  over: { id?: string; strict?: boolean } = {},
) =>
  await (over.strict === true ? checked : call)({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
    headers: over.id === undefined ? (who as never) : ({ ...(who as object), 'x-fy-request-id': over.id } as never),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as any;

/** What a write says under what it did. */
const hintOf = (response: Awaited<ReturnType<typeof send>>): string =>
  String((jsonBody(response) as { hint?: string }).hint ?? '');

const TOPIC = {
  title: 'Garden shed',
  premise: 'Build the shed.',
  context: '',
  tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: 'Frame first.' }],
};
const makeTopic = async (title = 'Garden shed') =>
  jsonBody(
    await send('POST', '/v1/topics', agentIn(LEAD), { topic: { ...TOPIC, title }, newItem: { reason: 'fixture' } }),
  ) as { id: string };

const todo = (topic: string, over: Record<string, unknown> = {}) =>
  itemFile({
    topic,
    title: 'Three jobs on the frame',
    type: 'todo',
    about: 'The frame needs three jobs.',
    context: 'The shed in the garden is being built. Its base stands, the frame comes next.',
    where: 'The base is level.',
    need: 'Tick them as you finish.',
    tabs: 'not-needed',
    steps: [
      { id: 'level', text: 'Check the base' },
      { id: 'brace', text: 'Fit the braces', detail: 'Corner ones first.' },
      { id: 'paint', text: 'Paint the boards' },
    ],
    after: 'Then the roof is ordered.',
    ...over,
  });
const makeItem = async (topic: string, item: object = todo(topic), who: Who = agentIn(LEAD)) => {
  const made = await send('POST', '/v1/agendas', who, { item });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return jsonBody(made) as { id: string; etag: string; topic: string };
};
const TEXTS: Record<string, string> = {
  level: 'Check the base',
  brace: 'Fit the braces',
  paint: 'Paint the boards',
  roof: 'Order the roof',
  tiles: 'Order the tiles',
};
/** His tap carries the words of the step he saw, as the app's does. */
const tick = (
  id: string,
  body: { round: number; step: string; done: boolean; text?: string },
  who: Who = human,
  requestId?: string,
) =>
  send(
    'PUT',
    `/v1/agendas/${id}/ticks`,
    who,
    { ...body, text: body.text ?? TEXTS[body.step] ?? 'x' },
    requestId === undefined ? {} : { id: requestId },
  );

describe('an item is written whole and read in both versions', () => {
  test('the plain version is what the build before this one reads; the page is beside it', async () => {
    const topic = await makeTopic();
    const made = await makeItem(topic.id);
    const got = await read(made.id);
    expect(got.page).toMatchObject({
      ...{ type: 'todo', leftOut: ['tabs'] },
      overview: [{ label: 'You wanted', text: 'The frame needs three jobs.' }],
    });
    expect(got.page.steps.map((step: { id: string }) => step.id)).toEqual(['level', 'brace', 'paint']);
    expect(got.page.ticks).toEqual({ round: 1, done: {} });
    expect(got.agenda.premise).toBe('The frame needs three jobs.');
    expect(got.agenda.context).toContain('Corner ones first.');
    expect(got.agenda.whereWeAre).toEndWith('The base is level.\n\nTick them as you finish.');
    expect(got.action.type).toBe('form');
    expect(got.action.fields[0]).toMatchObject({ type: 'many', required: false });
    // the build before this one would accept that very document
    expect(
      FrozenAgendaBodySchema.safeParse({
        ...got.agenda,
        rounds: got.agenda.rounds.map(({ reply: _r, ...round }: { reply?: unknown }) => round),
      }).success,
    ).toBe(true);
    expect(AgendaBodySchema.safeParse({ ...got.agenda, rounds: got.agenda.rounds }).success).toBe(true);
  });

  test('a list row carries nothing new: a todo is a form there', async () => {
    const topic = await makeTopic('List shed');
    await makeItem(topic.id);
    const list = jsonBody(await send('GET', `/v1/agendas?topic=${topic.id}`, human)) as { agendas: object[] };
    expect(Object.keys(list.agendas[0] as object).sort()).toEqual(
      ['action', 'at', 'id', 'state', 'title', 'urgency', 'waiting', 'whose'].sort(),
    );
  });

  test("today's body and an item together are refused", async () => {
    const topic = await makeTopic('Both shed');
    const both = await send('POST', '/v1/agendas', agentIn(LEAD), {
      item: todo(topic.id),
      agenda: {
        title: 'x',
        topic: topic.id,
        premise: 'p',
        whereWeAre: 'w',
        rounds: [{ action: { type: 'got-it' }, after: 'a' }],
      },
    });
    expect(both.status).toBe(400);
    expect(both.body).toContain('not both');
  });

  test('one request with newTopic makes the topic and the item, and a repeat makes no second topic', async () => {
    const item = todo('A1', { topic: undefined, newTopic: 'Fresh shed topic' });
    const first = await send('POST', '/v1/agendas', agentIn(LEAD), { item }, { id: 'req-new-topic-1' });
    expect(first.status).toBe(200);
    const made = jsonBody(first) as { id: string; topic: string };
    const again = await send('POST', '/v1/agendas', agentIn(LEAD), { item }, { id: 'req-new-topic-1' });
    expect(jsonBody(again)).toMatchObject({ id: made.id, topic: made.topic });
    const topic = jsonBody(await send('GET', `/v1/topics/${made.topic}`, human)) as {
      topic: { premise: string };
      agendas: object[];
    };
    expect(topic.topic.premise).toBe('The frame needs three jobs.');
    expect(topic.agendas).toHaveLength(1);
  });

  test('a stop between the topic and the item: the same request finishes it, a new request goes onto the topic that is there', async () => {
    const item = todo('A1', { topic: undefined, newTopic: 'Half made shed' });
    // the first write of the request happened (the topic), the second did not
    const half = await topics.createTopic(
      'asks',
      { topic: { title: 'Half made shed', premise: 'The frame needs three jobs.', context: '', tabs: [] }, urgency: 1 },
      { requestId: itemTopicRequestId('req-half'), by: LEAD },
    );
    const finished = await send('POST', '/v1/agendas', agentIn(LEAD), { item }, { id: 'req-half' });
    expect(finished.status).toBe(200);
    expect(jsonBody(finished)).toMatchObject({ topic: half.id });
    // a different half-made topic, then a NEW request id (the CLI makes one each run): the item is on that topic, and the answer says so
    const second = await topics.createTopic(
      'asks',
      { topic: { title: 'Lonely shed topic', premise: 'Lonely.', context: '', tabs: [] }, urgency: 1 },
      { requestId: 'something-else', by: LEAD },
    );
    const lonely = todo('A1', {
      topic: undefined,
      newTopic: 'Lonely shed topic',
      title: 'The lonely shed has no door',
    });
    const repeat = await send('POST', '/v1/agendas', agentIn(LEAD), { item: lonely }, { id: 'new-one', strict: true });
    expect([repeat.status, jsonBody(repeat)]).toMatchObject([200, { topic: second.id }]);
    expect(hintOf(repeat)).toContain(`#T${second.id.slice(1)} has this very name and is open`);
    const rows = jsonBody(await send('GET', '/v1/topics', human)) as { rows: { title: string }[] };
    expect(rows.rows.filter(row => row.title === 'Lonely shed topic')).toHaveLength(1);
  });
});

describe('his ticks', () => {
  test('the owner ticks: no version moves, the item is announced, nothing is an answer', async () => {
    const topic = await makeTopic('Tick shed');
    const made = await makeItem(topic.id);
    const before = await read(made.id);
    announced.length = 0;
    const ticked = await tick(made.id, { round: 1, step: 'brace', done: true });
    expect(ticked.status).toBe(200);
    expect(jsonBody(ticked)).toMatchObject({ round: 1, step: 'brace', done: true, changed: true });
    const after = await read(made.id);
    expect(Object.keys(after.page.ticks.done)).toEqual(['brace']);
    expect(after.etag).toBe(before.etag);
    expect(after.previous).toBeUndefined();
    expect(after.state).toBe('open');
    expect(after.waiting).toBe(before.waiting);
    expect(after.closedAs).toBeUndefined();
    expect(announced).toContain(made.id);
    // the same tick again is no change and no announcement
    announced.length = 0;
    expect(jsonBody(await tick(made.id, { round: 1, step: 'brace', done: true }))).toMatchObject({ changed: false });
    expect(announced).toEqual([]);
    // and he can take it back
    expect(jsonBody(await tick(made.id, { round: 1, step: 'brace', done: false }))).toMatchObject({ changed: true });
    expect((await read(made.id)).page.ticks.done).toEqual({});
  });

  test('a ferret, its lead included, cannot tick; a paired device can', async () => {
    const topic = await makeTopic('Who shed');
    const made = await makeItem(topic.id);
    expect((await tick(made.id, { round: 1, step: 'level', done: true }, agentIn(LEAD))).status).toBe(403);
    expect((await tick(made.id, { round: 1, step: 'level', done: true }, agentIn('f-other'))).status).toBe(403);
    expect((await tick(made.id, { round: 1, step: 'level', done: true }, device())).status).toBe(200);
  });

  test('another round, an unknown step and an item without steps are refused by name', async () => {
    const topic = await makeTopic('Refuse shed');
    const made = await makeItem(topic.id);
    const stale = await tick(made.id, { round: 2, step: 'level', done: true });
    expect(stale.status).toBe(409);
    expect(stale.body).toContain('not the current round');
    const unknown = await tick(made.id, { round: 1, step: 'nope', done: true });
    expect(unknown.status).toBe(409);
    expect(jsonBody(unknown).error).toContain('no step "nope"');
    const plain = await makeItem(topic.id, todo(topic.id, { title: 'Just know', type: 'got-it', steps: undefined }));
    expect((await tick(plain.id, { round: 1, step: 'level', done: true })).body).toContain('no steps');
  });

  test('two devices ticking two steps at once: both are kept', async () => {
    const topic = await makeTopic('Two shed');
    const made = await makeItem(topic.id);
    const results = await Promise.all([
      tick(made.id, { round: 1, step: 'level', done: true }, device('phone')),
      tick(made.id, { round: 1, step: 'paint', done: true }, device('laptop')),
    ]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    expect(Object.keys((await read(made.id)).page.ticks.done).sort()).toEqual(['level', 'paint']);
  });

  test('a rewrite keeps his ticks for steps that are still there, in either order with a tick at the same moment', async () => {
    const topic = await makeTopic('Merge shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const current = await read(made.id);
    const rewrite = todo(topic.id, {
      steps: [
        { id: 'level', text: 'Check the base' },
        { id: 'brace', text: 'Fit the braces' },
        { id: 'roof', text: 'Order the roof' },
      ],
      where: 'The braces are next.',
    });
    const [put, late] = await Promise.all([
      send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: current.etag, item: rewrite }),
      tick(made.id, { round: 1, step: 'brace', done: true }),
    ]);
    expect(put.status).toBe(200);
    expect([200, 409]).toContain(late.status);
    const after = await read(made.id);
    expect(after.page.ticks.done.level).toBeDefined();
    // a tap that got 200 is a tick that is there: a lost tick is never green
    if (late.status === 200) expect(after.page.ticks.done.brace).toBeDefined();
    expect(after.page.steps.map((step: { id: string }) => step.id)).toEqual(['level', 'brace', 'roof']);
    // a tick for the step the rewrite removed is refused
    const gone = await tick(made.id, { round: 1, step: 'paint', done: true });
    expect(gone.status).toBe(409);
    expect(after.etag).not.toBe(current.etag);
  });

  test('a file that carries ticks is refused', async () => {
    const topic = await makeTopic('Ticks file shed');
    const made = await makeItem(topic.id);
    const current = await read(made.id);
    const refused = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: current.etag,
      item: { ...todo(topic.id), ticks: { round: 1, done: {} } },
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toContain('ticks are his');
  });

  test('saying what the item already says is no change, whatever he has ticked since', async () => {
    const topic = await makeTopic('Same shed');
    const made = await makeItem(topic.id);
    const first = await read(made.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const same = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: first.etag, item: todo(topic.id) });
    expect(same.status).toBe(200);
    expect(jsonBody(same)).toMatchObject({ changed: false });
  });

  test('the type may change; ticks go when there are no steps any more', async () => {
    const topic = await makeTopic('Type shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const current = await read(made.id);
    const done = todo(topic.id, {
      type: 'got-it',
      steps: undefined,
      title: 'Three jobs on the frame',
      after: 'All finished.',
    });
    expect(
      (await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: current.etag, item: done })).status,
    ).toBe(200);
    const after = await read(made.id);
    expect(after.page.type).toBe('got-it');
    expect(after.page.steps).toBeUndefined();
    expect(after.page.ticks.done).toEqual({});
    expect(after.action.type).toBe('got-it');
  });
});

describe('after an answer', () => {
  test('his ticks go along into the next round: the same list may come back while a step is open', async () => {
    const topic = await makeTopic('Answer shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    await tick(made.id, { round: 1, step: 'brace', done: true });
    const current = await read(made.id);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'form', values: {} },
    });
    expect(answered.status).toBe(200);
    // a late tap for the answered round is refused
    expect((await tick(made.id, { round: 1, step: 'paint', done: true })).status).toBe(409);
    // the ferret brings the same three steps back: 2 of 3 are done on his screen
    const after = await read(made.id);
    const same = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: after.etag,
      item: todo(topic.id, { where: 'The paint is left.' }),
    });
    expect(same.status).toBe(200);
    const moved = await read(made.id);
    expect(moved.agenda.rounds).toHaveLength(2);
    expect(moved.page.ticks.round).toBe(2);
    expect(Object.keys(moved.page.ticks.done).sort()).toEqual(['brace', 'level']);
    // and he can tick the third in the new round
    expect((await tick(made.id, { round: 2, step: 'paint', done: true })).status).toBe(200);
  });

  test('every step ticked and sent: the same list again IS asked again; a step that was reworded loses its tick, and the answer says so', async () => {
    const topic = await makeTopic('All done shed');
    const made = await makeItem(topic.id);
    for (const step of ['level', 'brace', 'paint']) await tick(made.id, { round: 1, step, done: true });
    const current = await read(made.id);
    await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'form', values: {} },
    });
    const after = await read(made.id);
    const again = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: after.etag,
      item: todo(topic.id),
    });
    expect(again.status).toBe(400);
    expect(jsonBody(again).error).toContain('already answered');
    const reworded = todo(topic.id, {
      steps: [
        { id: 'level', text: 'Check the base is level' },
        { id: 'brace', text: 'Fit the braces', detail: 'Corner ones first.' },
        { id: 'paint', text: 'Paint the boards' },
      ],
    });
    const next = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: after.etag, item: reworded });
    expect(next.status).toBe(200);
    expect(jsonBody(next).hadTicked).toEqual(['Check the base']);
    expect(Object.keys((await read(made.id)).page.ticks.done).sort()).toEqual(['brace', 'paint']);
  });

  test('a tick on a step whose detail changed stays, and the answer names it', async () => {
    const topic = await makeTopic('Detail shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'brace', done: true });
    const current = await read(made.id);
    const put = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: current.etag,
      item: todo(topic.id, {
        steps: [
          { id: 'level', text: 'Check the base' },
          { id: 'brace', text: 'Fit the braces', detail: 'Use the long screws.' },
          { id: 'paint', text: 'Paint the boards' },
        ],
      }),
    });
    expect(put.status).toBe(200);
    expect(jsonBody(put).detailChanged).toEqual(['Fit the braces']);
    expect(Object.keys((await read(made.id)).page.ticks.done)).toEqual(['brace']);
  });
});

describe("an item that carries request fields stays on today's body", () => {
  test('item and request together are refused at the door', async () => {
    const topic = await makeTopic('Request shed');
    const refused = await send('POST', '/v1/agendas', agentIn(LEAD), {
      item: todo(topic.id),
      request: { place: 'request' },
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toContain('request fields');
  });
});

describe('what the build before this one does to an item it opens', () => {
  test('its put of the document it read, unchanged, is "no change": the page and his ticks stay', async () => {
    const topic = await makeTopic('Old put shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const current = await read(made.id);
    // the old build sends back exactly the agenda it read (no page, no replies)
    const plain = {
      ...current.agenda,
      rounds: current.agenda.rounds.map(({ reply: _reply, ...round }: { reply?: unknown }) => round),
    };
    const put = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: current.etag, agenda: plain });
    expect(put.status).toBe(200);
    expect(jsonBody(put)).toMatchObject({ changed: false });
    const after = await read(made.id);
    expect(after.etag).toBe(current.etag);
    expect(Object.keys(after.page.ticks.done)).toEqual(['level']);
  });

  test('renumbering is refused: the words of a step under another id', async () => {
    const topic = await makeTopic('Renumber shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const current = await read(made.id);
    const renamed = todo(topic.id, {
      steps: [
        { id: 'base', text: 'Check the base' },
        { id: 'brace', text: 'Fit the braces', detail: 'Corner ones first.' },
        { id: 'paint', text: 'Paint the boards' },
      ],
    });
    const put = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: current.etag, item: renamed });
    expect(put.status).toBe(400);
    expect(jsonBody(put).error).toContain('keep the id level');
    expect((await read(made.id)).page.ticks.done.level).toBeDefined();
  });

  test('the words of a ticked step changed: refused, then accepted with --still-true step:<id>', async () => {
    const topic = await makeTopic('Reword shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const current = await read(made.id);
    const steps = [
      { id: 'level', text: 'Check the base is level' },
      { id: 'brace', text: 'Fit the braces', detail: 'Corner ones first.' },
      { id: 'paint', text: 'Paint the boards' },
    ];
    const refused = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: current.etag,
      item: todo(topic.id, { steps }),
    });
    expect(refused.status).toBe(400);
    expect(jsonBody(refused).error).toContain('--still-true step:level');
    const said = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: current.etag,
      item: todo(topic.id, { steps }),
      stillTrue: ['step:level'],
    });
    expect(said.status).toBe(200);
    expect(Object.keys((await read(made.id)).page.ticks.done)).toEqual(['level']);
  });

  test('a ticked step taken out is allowed and the answer says he had ticked it', async () => {
    const topic = await makeTopic('Remove shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'paint', done: true });
    const current = await read(made.id);
    const fewer = todo(topic.id, {
      steps: [
        { id: 'level', text: 'Check the base' },
        { id: 'brace', text: 'Fit the braces', detail: 'Corner ones first.' },
      ],
    });
    const put = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: current.etag, item: fewer });
    expect(put.status).toBe(200);
    expect(jsonBody(put).hadTicked).toEqual(['Paint the boards']);
    expect((await read(made.id)).page.ticks.done).toEqual({});
  });

  test('his tap carries the words he saw: a step that says something else now refuses it', async () => {
    const topic = await makeTopic('Words shed');
    const made = await makeItem(topic.id);
    const stale = await tick(made.id, { round: 1, step: 'level', done: true, text: 'Check the old base' });
    expect(stale.status).toBe(409);
    expect(jsonBody(stale).error).toContain('read the item again');
    expect((await read(made.id)).page.ticks.done).toEqual({});
  });

  test('the older put of a changed document on an item with a page is refused; the same words stay "no change"', async () => {
    const topic = await makeTopic('Old put refused shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    const current = await read(made.id);
    const plain = {
      ...current.agenda,
      rounds: current.agenda.rounds.map(({ reply: _reply, ...round }: { reply?: unknown }) => round),
    };
    const changed = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: current.etag,
      agenda: { ...plain, whereWeAre: 'Something else.' },
    });
    expect(changed.status).toBe(400);
    expect(jsonBody(changed).error).toContain('fy agenda show');
    expect(Object.keys((await read(made.id)).page.ticks.done)).toEqual(['level']);
  });

  test('the ferret that made the item reads it with its page; the document route no longer serves an agenda', async () => {
    const topic = await makeTopic('Ferret read shed');
    const made = await makeItem(topic.id);
    const asFerret = jsonBody(await send('GET', `/v1/agendas/${made.id}`, agentIn(LEAD)));
    expect(asFerret.page).toMatchObject({ type: 'todo' });
  });

  test('a sub-ferret cannot raise an item', async () => {
    const topic = await makeTopic('Sub shed');
    const directory = {
      leadOf: async (id: string) => (id === 'f-sub' ? LEAD : undefined),
      addressOf: async (id: string) => id,
      readable: async () => true,
    };
    const guarded = routeDispatcher(topicRoutes(topics, undefined, true, directory as never));
    const ask = async (who: Who) =>
      await guarded({
        method: 'POST',
        path: '/v1/agendas',
        headers: who as never,
        body: JSON.stringify({ item: todo(topic.id, { title: 'Sub item ' + String(who === human) }) }),
      });
    expect((await ask(agentIn('f-sub'))).status).toBe(403);
  });
});

describe('what the ferret is told when he answers a to-do', () => {
  test('the delivery names what he ticked and what is still open, from the ticks the daemon holds', async () => {
    const topic = await makeTopic('Delivery shed');
    const made = await makeItem(topic.id);
    await tick(made.id, { round: 1, step: 'level', done: true });
    await tick(made.id, { round: 1, step: 'brace', done: true });
    const current = await read(made.id);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'form', values: {} },
    });
    expect(answered.status).toBe(200);
    const queued = await rig
      .db()
      .read<{ effect_id: string; payload: string }>(
        'SELECT effect_id, payload FROM outbox ORDER BY effect_id LIMIT 50',
      );
    const delivered = queued.ok
      ? queued.value.map(row => (JSON.parse(row.payload) as { text?: string }).text ?? '')
      : [];
    const mine = delivered.find(text => text.includes(`^${made.id}`));
    expect(mine).toContain('still open: «Paint the boards»');
    expect(mine).toContain('done: «Check the base», «Fit the braces»');
    expect(mine).not.toMatch(/\): done\b/u);
  });
});

describe('the checks a ferret meets (checks on)', () => {
  test('an item put is written whatever it left as it was, and the ferret is told what that is; named as still true, nothing is said', async () => {
    const topic = await makeTopic('Still true shed');
    const made = await makeItem(topic.id);
    // only a line over the tabs changes: `now` is said again word for word, and the wish may stay as it was
    const put = async (text: string, stillTrue?: readonly string[]) =>
      await send(
        'PUT',
        `/v1/agendas/${made.id}`,
        agentIn(LEAD),
        {
          etag: (await read(made.id)).etag,
          item: {
            ...todo(topic.id),
            overview: [
              { label: 'You wanted', text: 'The frame needs three jobs.' },
              { label: 'Now', text },
            ],
          },
          ...(stillTrue && { stillTrue }),
        },
        { strict: true },
      );
    const first = await put('One is done');
    expect([first.status, jsonBody(first)]).toMatchObject([200, { changed: true }]);
    expect(hintOf(first)).toContain('Left as before: now, steps. If that is not true any more, write it again.');
    expect((await read(made.id)).page.overview[1]).toEqual({ label: 'Now', text: 'One is done' });
    const second = await put('Two are done', ['now', 'steps']);
    expect([second.status, jsonBody(second)]).toMatchObject([200, { changed: true }]);
    expect(hintOf(second)).not.toContain('Left as before');
  });

  test('after the owner answered, an item that still says word for word what they read is written, and its ferret is told in one sentence', async () => {
    const topic = await makeTopic('Heard shed');
    const asked = todo(topic.id, {
      type: 'form',
      steps: undefined,
      fields: [{ id: 'colour', type: 'text', label: 'Which colour?' }],
    });
    const put = async (over: Record<string, unknown>, stillTrue?: readonly string[]) => {
      const made = await makeItem(topic.id, asked);
      const before = await read(made.id);
      const said = { type: 'words', text: 'Neither, tell me more about the paint.' };
      expect(
        (await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: before.etag, reply: said })).status,
      ).toBe(200);
      const { etag } = await read(made.id);
      const item = { ...asked, type: 'got-it', fields: undefined, ...over };
      const body = { etag, item, ...(stillTrue && { stillTrue }) };
      const written = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), body, { strict: true });
      expect([written.status, jsonBody(written)]).toMatchObject([200, { changed: true }]);
      return hintOf(written);
    };
    const line = { overview: [{ label: 'Now', text: 'About the paint' }] };
    for (const over of [{}, line, { title: 'About the paint' }])
      expect(await put(over)).toContain('The owner answered this, and `now` says word for word what they read before');
    expect(await put({}, ['now'])).not.toContain('The owner answered this');
    expect(await put({ now: 'The paint is oil paint.' })).not.toContain('The owner answered this');
  });

  test('a choice that ends with the line "You asked:" is the same question after he answered it: the same words again are sent back', async () => {
    const topic = await makeTopic('Asked again shed');
    const choice = {
      type: 'choice',
      steps: undefined,
      options: [{ label: 'Green' }, { label: 'Grey' }],
      recommended: 'Green',
      why: 'It fits the garden.',
      need: 'You asked: can it do X?',
    };
    const made = await makeItem(topic.id, todo(topic.id, choice));
    const before = await read(made.id);
    expect(
      (
        await send('POST', `/v1/agendas/${made.id}/answer`, human, {
          etag: before.etag,
          reply: { type: 'choice', choice: 'green' },
        })
      ).status,
    ).toBe(200);
    const again = await send(
      'PUT',
      `/v1/agendas/${made.id}`,
      agentIn(LEAD),
      // Another sentence in the box (written as the file is made, not as a key of the converted one), the same question.
      { etag: (await read(made.id)).etag, item: todo(topic.id, { ...choice, where: 'The base is level, and dry.' }) },
      { strict: true },
    );
    const { error } = jsonBody(again) as { error: string };
    expect([again.status, error]).toEqual([400, expect.stringContaining('the owner already answered this')]);
    expect(error).not.toContain('gone');
    // The way the ferret takes after the first sentence (it says what still holds) is the same answer: the owner is not asked again what they answered.
    const named = await send(
      'PUT',
      `/v1/agendas/${made.id}`,
      agentIn(LEAD),
      {
        etag: (await read(made.id)).etag,
        item: todo(topic.id, { ...choice, where: 'The base is level, and dry.' }),
        stillTrue: ['recommended', 'options'],
      },
      { strict: true },
    );
    expect([named.status, (jsonBody(named) as { error?: string }).error]).toEqual([
      400,
      expect.stringContaining('the owner already answered this'),
    ]);
  });

  test('finished: the lines over it stay, and the result is all of "Now"', async () => {
    const topic = await makeTopic('Based shed');
    const made = await makeItem(topic.id);
    await topics.finishAgenda(made.id as never, 'The frame is done.', { requestId: 'based-done', by: LEAD });
    const done = await read(made.id);
    expect(done.page.overview).toEqual([{ label: 'You wanted', text: 'The frame needs three jobs.' }]);
    expect(done.agenda.whereWeAre).toBe('You did not answer this: Three jobs on the frame. The frame is done.');
  });

  test('the same question again goes onto the open one, whole on a tab there; with other words, or with --new, it is another, and the reason stands on it', async () => {
    const topic = await makeTopic('Near shed');
    const first = await makeItem(topic.id);
    const near = await send('POST', '/v1/agendas', agentIn(LEAD), { item: todo(topic.id) }, { strict: true });
    expect([near.status, jsonBody(near)]).toMatchObject([200, { id: first.id, existing: true, topic: topic.id }]);
    expect(hintOf(near)).toContain(`^${first.id} asks this already, word for word`);
    expect(hintOf(near)).toContain('fy agenda merge --undo A');
    for (const old of ['fy agenda doc', 'topic new']) expect(hintOf(near)).not.toContain(old);
    const kept = await read(first.id);
    expect(kept.etag).toBe((jsonBody(near) as { etag: string }).etag);
    expect(kept.page.tabs).toHaveLength(1);
    const wet = todo(topic.id, { where: 'The base is wet since the rain.' });
    const words = await send('POST', '/v1/agendas', agentIn(LEAD), { item: wet }, { strict: true });
    expect([words.status, (jsonBody(words) as { id: string }).id === first.id]).toEqual([200, false]);
    expect(hintOf(words)).toContain(`${first.id} «Three jobs on the frame»`);
    const passed = await send(
      'POST',
      '/v1/agendas',
      agentIn(LEAD),
      { item: todo(topic.id), newItem: { reason: 'a different job entirely' } },
      { strict: true },
    );
    expect(passed.status).toBe(200);
    const created = jsonBody(passed) as { id: string };
    expect(created.id).not.toBe(first.id);
    const messages = await rig
      .db()
      .read<{ text: string }>(`SELECT text FROM ask_messages WHERE ask_id = ${Number(created.id.slice(1))} LIMIT 5`);
    expect(messages.ok && messages.value.map(row => row.text).join(' ')).toContain('a different job entirely');
    const bare = await send(
      'POST',
      '/v1/agendas',
      agentIn(LEAD),
      { item: todo(topic.id), newItem: {} },
      { strict: true },
    );
    expect([first.id, created.id]).not.toContain((jsonBody(bare) as { id: string }).id);
  });

  test('two equal adds at once with a new topic make ONE topic and ONE item', async () => {
    const make = (id: string) =>
      send(
        'POST',
        '/v1/agendas',
        agentIn(LEAD),
        { item: todo('A1', { topic: undefined, newTopic: 'Race shed topic', title: 'The race for the shed' }) },
        { strict: true, id },
      );
    const [one, two] = await Promise.all([make('race-1'), make('race-2')]);
    expect([one.status, two.status]).toEqual([200, 200]);
    const [first, second] = [jsonBody(one), jsonBody(two)] as [{ id: string }, { id: string }];
    expect(second.id).toBe(first.id);
    const topics = jsonBody(await send('GET', '/v1/topics', human)) as { rows: { title: string }[] };
    expect(topics.rows.filter(row => row.title === 'Race shed topic')).toHaveLength(1);
  });

  test('at the most open asks a ferret may have a new topic is never made', async () => {
    const topic = await makeTopic('Cap topic');
    for (let n = 0; n < MAX_OPEN_PER_FERRET; n += 1)
      await makeItem(topic.id, todo(topic.id, { title: `Cap item ${n}`, about: `About ${n} is its own thing.` }));
    const before = (jsonBody(await send('GET', '/v1/topics', human)) as { rows: unknown[] }).rows.length;
    const full = await send('POST', '/v1/agendas', agentIn(LEAD), {
      item: todo('A1', { topic: undefined, newTopic: 'One more topic' }),
    });
    expect(full.status).toBe(409);
    expect(jsonBody(full).code).toBe('full');
    expect((jsonBody(await send('GET', '/v1/topics', human)) as { rows: unknown[] }).rows.length).toBe(before);
  }, 60_000);
});

describe('what his answer itself says counts as done: the message and the next round (read 3)', () => {
  const deliveredFor = async (id: string): Promise<string | undefined> => {
    const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox ORDER BY effect_id LIMIT 50');
    return (queued.ok ? queued.value.map(row => (JSON.parse(row.payload) as { text?: string }).text ?? '') : []).find(
      text => text.includes(`^${id}`),
    );
  };

  test('a one-step to-do answered with Got it is done, in the message and in the next round; the same list again is "already answered"', async () => {
    const topic = await makeTopic('One step shed');
    const one = todo(topic.id, { steps: [{ id: 'restart', text: 'Restart the laptop' }] });
    const made = await makeItem(topic.id, one);
    const current = await read(made.id);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'got-it' },
    });
    expect(answered.status).toBe(200);
    const told = await deliveredFor(made.id);
    expect(told).toContain('done: «Restart the laptop»');
    expect(told).toContain('still open: none');
    expect(told).not.toContain('not everything is done');
    const after = await read(made.id);
    const again = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), { etag: after.etag, item: one });
    expect(again.status).toBe(400);
    expect(jsonBody(again).error).toContain('already answered');
  });

  test('steps picked inside the answer (no ticks) are done in the message and go along into the next round', async () => {
    const topic = await makeTopic('Picked shed');
    const made = await makeItem(topic.id);
    const current = await read(made.id);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'form', values: { steps: ['Check the base', 'Fit the braces'] } },
    });
    expect(answered.status).toBe(200);
    const told = await deliveredFor(made.id);
    expect(told).toContain('done: «Check the base», «Fit the braces»');
    expect(told).toContain('still open: «Paint the boards»');
    expect(told).not.toMatch(/still open:.*Check the base/u);
    const after = await read(made.id);
    const same = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: after.etag,
      item: todo(topic.id, { where: 'The paint is left.' }),
    });
    expect(same.status).toBe(200);
    expect(jsonBody(same).hadTicked).toBeUndefined();
    expect(Object.keys((await read(made.id)).page.ticks.done).sort()).toEqual(['brace', 'level']);
  });
});

describe('the sentences follow the door that was used (read 3)', () => {});

describe('read 3, the two parts meeting', () => {
  const yesNo = (topic: string, title: string, over: Record<string, unknown> = {}) =>
    itemFile({
      topic,
      title,
      type: 'choice',
      about: `${title} is on the list.`,
      where: 'Nothing is done.',
      need: 'Pick one.',
      tabs: 'not-needed',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 'Yes',
      why: 'It is the plan.',
      after: 'Then the next job.',
      ...over,
    });

  test('another question with the same Yes / No after an answer is a new question; the same question is not', async () => {
    const topic = await makeTopic('Paint questions');
    const made = await makeItem(topic.id, yesNo(topic.id, 'Paint the door?'));
    const current = await read(made.id);
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'choice', choice: 'yes' },
    });
    expect(answered.status).toBe(200);
    const after = await read(made.id);
    const sameAgain = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: after.etag,
      item: yesNo(topic.id, 'Paint the door?', { where: 'Still nothing.' }),
    });
    expect(sameAgain.status).toBe(400);
    expect(jsonBody(sameAgain).error).toContain('already answered');
    const other = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: after.etag,
      item: yesNo(topic.id, 'Paint the window?', {
        about: 'The window frame is bare.',
        need: 'Pick one for the window.',
      }),
    });
    expect([other.status, other.status === 200 ? '' : other.body]).toEqual([200, '']);
  });

  test('the same question under a NEW topic title is another one: both are made, and the ferret is told of the first', async () => {
    const fence = await makeTopic('Fence topic');
    const first = await makeItem(
      fence.id,
      todo(fence.id, { title: 'Order the fence boards', about: 'The fence boards are needed.' }),
    );
    const again = (over: Record<string, unknown> = {}) => ({
      item: todo('A1', {
        topic: undefined,
        newTopic: 'Quarry gates',
        title: 'Order the fence boards',
        about: 'The fence boards are needed.',
      }),
      ...over,
    });
    const quarries = async () =>
      (jsonBody(await send('GET', '/v1/topics', human)) as { rows: { title: string }[] }).rows.filter(
        row => row.title === 'Quarry gates',
      );
    const other = await send('POST', '/v1/agendas', agentIn(LEAD), again(), { strict: true });
    expect([other.status, (jsonBody(other) as { id: string }).id === first.id]).toEqual([200, false]);
    expect(hintOf(other)).toContain(`${first.id} «Order the fence boards»`);
    expect(await quarries()).toHaveLength(1);
    const reason = 'a different fence entirely';
    const passed = await send('POST', '/v1/agendas', agentIn(LEAD), again({ newItem: { reason } }), { strict: true });
    expect(passed.status).toBe(200);
    expect(await quarries()).toHaveLength(2);
  });
});

describe('read 4: a to-do is compared by its steps, not by its words around them', () => {
  test('all steps done and sent: the same list with only the need reworded is already answered', async () => {
    const topic = await makeTopic('Reworded shed');
    const made = await makeItem(topic.id);
    for (const step of ['level', 'brace', 'paint']) await tick(made.id, { round: 1, step, done: true });
    const current = await read(made.id);
    await send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: current.etag,
      reply: { type: 'form', values: {} },
    });
    const after = await read(made.id);
    const again = await send('PUT', `/v1/agendas/${made.id}`, agentIn(LEAD), {
      etag: after.etag,
      item: todo(topic.id, { need: 'Tick them off one by one.' }),
    });
    expect(again.status).toBe(400);
    expect(jsonBody(again).error).toContain('already answered');
    // the way out is in the sentence: the same job a second time is a new step id
    expect(jsonBody(again).error).toContain('new id');
  });
});
