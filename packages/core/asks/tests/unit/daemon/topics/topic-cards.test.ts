/**
 * THE TOPIC CARDS on a real `asks.sqlite` (the rows of the unit tier; the 200-topic rows with ten full size are the integration file's): where each topic stands, what waits for the owner, the decisions the owner's answer closed,
 * the order, the cut at 200 with `more`, and one ferret's own topics. A topic's body is never in the answer.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type AgendaCreate, type AskId, TOPIC_CARDS_LIMIT } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';

let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
const clock = {
  now: () =>
    `2026-12-27T08:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}.000Z`,
};
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => ferret === 'helper-ferret',
    mask: async texts => texts.map(text => text.replaceAll('hunter2-made-up', '[secret]')),
  });
});
afterAll(async () => await rig.dispose());
const meta = () => ({ requestId: crypto.randomUUID(), by: 'host' });

const topic = async (
  title: string,
  tabs: { id: string; title: string; type: string; body: string }[],
  premise = 'The premise. More.',
) => await topics.createTopic('asks', { topic: { title, premise, tabs } }, meta());
const agenda = (on: AskId, title: string, action: 'choice' | 'got-it' = 'choice'): AgendaCreate => ({
  agenda: {
    title,
    topic: on,
    premise: 'Why now.',
    context: '',
    whereWeAre: 'Nothing yet.',
    rounds: [
      {
        action:
          action === 'got-it'
            ? { type: 'got-it' }
            : {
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
    links: { tasks: [], artifacts: [] },
  },
  urgency: 1,
});
const raise = async (on: AskId, title: string, action: 'choice' | 'got-it' = 'choice') =>
  await topics.raiseAgenda('board', agenda(on, title, action), { ...meta(), raiseKey: `k:${crypto.randomUUID()}` });
const answer = async (id: AskId) => {
  const read = await topics.readAgenda(id, { existing: false });
  if (read === undefined) throw new Error('no agenda');
  await topics.answerAgenda(
    'asks',
    id,
    { etag: read.etag, reply: { type: 'choice', choice: 'a' } },
    { ...meta(), by: 'device:phone' },
  );
};
const raw = async (sql: string, params: readonly unknown[]): Promise<void> => {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params: [...params] }],
    changes: [],
  });
  if (!done.ok) throw new Error('raw statement failed');
};
const cards = async (query: { ferret?: string } = {}) => await topics.topicCards('asks', query);

describe('a card per open topic', () => {
  test('where it stands: the first sentence of the status tab, else the premise (marked as that), at most 160 characters', async () => {
    tick += 1;
    const status = await topic('With a status', [
      { id: 's', title: 'Status', type: 'status', body: '**Ready to ship.** The rest is detail.' },
    ]);
    const none = await topic(
      'Without one',
      [{ id: 'n', title: 'Notes', type: 'summary', body: 'Not a status.' }],
      'A premise sentence. And more words.',
    );
    const long = await topic('Long', [{ id: 's', title: 'Status', type: 'status', body: `${'word '.repeat(80)}end.` }]);
    const read = await cards();
    const by = (id: string) => read.cards.find(card => card.id === id);
    expect(by(status.id)?.line).toEqual({ text: 'Ready to ship.', kind: 'status' });
    expect(by(none.id)?.line).toEqual({ text: 'A premise sentence.', kind: 'premise' });
    const clipped = by(long.id)?.line;
    expect(clipped?.kind).toBe('status');
    expect(clipped?.text.length).toBeLessThanOrEqual(161);
  });
  test('a second read gives the same lines (kept by id and version) and a rewrite of the status shows at once', async () => {
    tick += 1;
    const made = await topic('Kept', [{ id: 's', title: 'Status', type: 'status', body: 'First line.' }]);
    expect((await cards()).cards.find(card => card.id === made.id)?.line?.text).toBe('First line.');
    expect((await cards()).cards.find(card => card.id === made.id)?.line?.text).toBe('First line.');
    const read = await topics.readTopic(made.id, { existing: false });
    if (read === undefined) throw new Error('no topic');
    await topics.replaceTopic(
      'asks',
      made.id,
      {
        etag: read.etag,
        topic: { ...read.topic, tabs: [{ id: 's', title: 'Status', type: 'status', body: 'Second line.' }] },
      } as never,
      meta(),
    );
    expect((await cards()).cards.find(card => card.id === made.id)?.line?.text).toBe('Second line.');
  });
  test('no body of any topic is in the answer', async () => {
    const text = JSON.stringify(await cards());
    expect(text).not.toContain('Not a status.');
  });
});

describe('what waits for the owner, and the decisions', () => {
  test('three open items make waiting 3; answering one makes it 2 at once, and a decision of 1', async () => {
    tick += 1;
    const made = await topic('Counted', []);
    const items = [await raise(made.id, 'One'), await raise(made.id, 'Two'), await raise(made.id, 'Three')];
    const before = (await cards()).cards.find(card => card.id === made.id);
    expect([before?.waiting, before?.decisions]).toEqual([3, 0]);
    await answer(items[0] as AskId);
    const after = (await cards()).cards.find(card => card.id === made.id);
    expect([after?.waiting, after?.decisions]).toEqual([2, 1]);
  });
  test('an item that only says Got it asks nothing: it is not waiting, and a question of a program on the topic is', async () => {
    tick += 1;
    const made = await topic('Told and asked', []);
    await raise(made.id, 'Read me', 'got-it');
    expect((await cards()).cards.find(each => each.id === made.id)?.waiting).toBe(0);
    await raise(made.id, 'Decide me');
    expect((await cards()).cards.find(each => each.id === made.id)?.waiting).toBe(1);
  });
  test('a to-do with a step open waits for the owner though its action is Got it; ticked or a plain Got it it does not', async () => {
    tick += 1;
    const made = await topic('Jobs and news', []);
    const job = await raise(made.id, 'Restart the laptop', 'got-it');
    const waitingNow = async () => (await cards()).cards.find(each => each.id === made.id)?.waiting;
    expect(await waitingNow()).toBe(0);
    const page = (done: object) =>
      JSON.stringify({ type: 'todo', steps: [{ id: 'one', text: 'Restart' }], ticks: { round: 1, done } });
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.page', json(?)) WHERE ask_id = ?", [
      page({}),
      Number(String(job).slice(1)),
    ]);
    expect(await waitingNow()).toBe(1);
    await raw("UPDATE ask_objects SET body_json = json_set(body_json, '$.page', json(?)) WHERE ask_id = ?", [
      page({ one: 'x' }),
      Number(String(job).slice(1)),
    ]);
    expect(await waitingNow()).toBe(0);
  });

  test("a helper's question to its lead is not counted as waiting for the owner", async () => {
    tick += 1;
    const made = await topic('Helper asks', []);
    const item = await topics.raiseAgenda('board', agenda(made.id, 'Which way?'), { ...meta(), raiseKey: 'k:helper' });
    // As a helper's own raise is stored: raised by an agent, in the helper's name.
    await raw("UPDATE asks SET raised_by = 'agent', from_ferret = 'helper-ferret' WHERE id = ?", [
      Number(String(item).slice(1)),
    ]);
    const card = (await cards()).cards.find(each => each.id === made.id);
    expect(card?.waiting).toBe(0);
  });

  test("a helper's Request on a topic waits for the owner, so does a part's question in a helper's name; its plain item rests on its lead", async () => {
    tick += 1;
    const made = await topic('Helper requests', []);
    const waitingNow = async () => (await cards()).cards.find(each => each.id === made.id)?.waiting;
    const plain = await topics.raiseAgenda('board', agenda(made.id, 'Plain from the helper'), {
      ...meta(),
      raiseKey: 'k:plain',
    });
    await raw("UPDATE asks SET raised_by = 'agent', from_ferret = 'helper-ferret' WHERE id = ?", [
      Number(String(plain).slice(1)),
    ]);
    expect(await waitingNow()).toBe(0);
    await raw(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, '{}', 'x', '2099-01-01T00:00:00.000Z', 'k')",
      [Number(String(plain).slice(1))],
    );
    expect(await waitingNow()).toBe(1);
  });

  test('a saved secret in a premise or a status tab is hidden in the line, and the line follows the newest version only', async () => {
    tick += 1;
    const one = await topic('Secret premise', [], 'The key is hunter2-made-up. More.');
    const two = await topic('Secret status', [
      { id: 's', title: 'Status', type: 'status', body: 'Use hunter2-made-up now. Then more.' },
    ]);
    const lines = (await cards()).cards;
    expect(lines.find(each => each.id === one.id)?.line?.text).toBe('The key is [secret].');
    expect(lines.find(each => each.id === two.id)?.line?.text).toBe('Use [secret] now.');
    expect(JSON.stringify(lines)).not.toContain('hunter2');
  });
  test('a Got it that was read is no decision, and nothing waiting shows 0 (the page draws nothing for it)', async () => {
    tick += 1;
    const made = await topic('Notices', []);
    const note = await raise(made.id, 'Read me', 'got-it');
    const read = await topics.readAgenda(note, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    await topics.answerAgenda('asks', note, { etag: read.etag, reply: { type: 'got-it' } } as never, {
      ...meta(),
      by: 'device:phone',
    });
    const card = (await cards()).cards.find(each => each.id === made.id);
    expect([card?.waiting, card?.decisions]).toEqual([0, 0]);
  });
});

describe('the order, the cut and one ferret', () => {
  test('what waits is first, then the newest change', async () => {
    tick += 1;
    const quiet = await topic('Quiet', []);
    tick += 1;
    const busy = await topic('Busy', []);
    await raise(busy.id, 'Waiting');
    const ids = (await cards()).cards.map(card => card.id);
    expect(ids.indexOf(busy.id)).toBeLessThan(ids.indexOf(quiet.id));
    const first = (await cards()).cards.findIndex(card => card.waiting === 0);
    expect((await cards()).cards.slice(first).every(card => card.waiting === 0)).toBe(true);
  });
  test('?ferret= keeps only the topics that ferret leads or raised, counted after the filter', async () => {
    const mine = await topics.createTopic(
      'some-ferret',
      { topic: { title: 'Mine', premise: 'P', tabs: [] } },
      { requestId: crypto.randomUUID() },
    );
    const read = await cards({ ferret: 'some-ferret' });
    expect(read.cards.map(card => card.id)).toContain(mine.id);
    expect(read.cards.length).toBeLessThan((await cards()).cards.length);
    expect(read.more).toBe(false);
  });
  test('the door is the one every list uses: a caller sees exactly the topics asks.find shows it', async () => {
    const shown = (
      await rig
        .service()
        .find('some-ferret', { type: ['topic'], requests: 'none', state: ['open'], limit: 200 } as never)
    ).rows.map(row => row.id);
    const read = await topics.topicCards('some-ferret', {});
    expect(read.cards.map(card => card.id).sort()).toEqual([...shown].sort().slice(0, TOPIC_CARDS_LIMIT));
  });
});

describe('the route', () => {
  test("GET /v1/topic-overview answers the same read, with ?ferret= for one ferret's topics", async () => {
    const dispatch = routeDispatcher(topicRoutes(topics, undefined, false));
    const ask = async (query: readonly (readonly [string, string])[]) =>
      jsonBody(await dispatch({ method: 'GET', path: '/v1/topic-overview', query, headers: human } as never)) as {
        cards: { id: string }[];
        total: number;
      };
    const all = await ask([]);
    expect(all.cards.length).toBe(all.total);
    const mine = await topics.createTopic(
      'some-ferret-2',
      { topic: { title: 'Mine too', premise: 'P', tabs: [] } },
      { requestId: crypto.randomUUID() },
    );
    const own = await ask([['ferret', 'some-ferret-2']]);
    expect(own.cards.map(card => card.id)).toEqual([mine.id]);
  });
});
