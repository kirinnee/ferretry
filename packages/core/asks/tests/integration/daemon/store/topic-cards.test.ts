/**
 * THE TOPIC CARDS on a real `asks.sqlite`: where each topic stands, what waits for the owner, the decisions the owner's answer closed,
 * the order, the cut at 200 with `more`, and one ferret's own topics. A topic's body is never in the answer.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type AgendaCreate, type AskId, TOPIC_CARDS_LIMIT } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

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
  test('more than 200 open topics: 200 are shown, "more" says so, and what waits is never the part that is cut', async () => {
    const before = (await cards()).cards.length;
    // TEN of them full size (tabs of 390,000 characters together), the rest small.
    const big = [
      { id: 's', title: 'Status', type: 'status', body: `Big one. ${'x'.repeat(190_000)}` },
      { id: 'n', title: 'Notes', type: 'summary', body: 'y'.repeat(200_000) },
    ];
    for (let made = before; made < TOPIC_CARDS_LIMIT + 5; made += 1)
      await topic(`Filler ${String(made)}`, made - before < 10 ? big : []);
    tick += 1;
    const last = await topic('Waits but is the oldest-looking', []);
    await raise(last.id, 'Waits');
    const read = await cards();
    expect(read.cards).toHaveLength(TOPIC_CARDS_LIMIT);
    expect(read.more).toBe(true);
    expect(read.total).toBeGreaterThan(TOPIC_CARDS_LIMIT);
    expect(read.cards.some(card => card.id === last.id)).toBe(true);
  });
  test('time with 200 topics, ten of them full size: the first read and the second (the line is kept by id and version)', async () => {
    const first = performance.now();
    await cards();
    const firstMs = performance.now() - first;
    const second = performance.now();
    const read = await cards();
    const secondMs = performance.now() - second;
    console.log(
      `topic cards, 200 topics, ten full size: first read ${firstMs.toFixed(0)} ms, second read ${secondMs.toFixed(0)} ms`,
    );
    expect(read.cards.filter(card => card.line?.text === 'Big one.').length).toBeGreaterThanOrEqual(10);
    expect(secondMs).toBeLessThan(100);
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
