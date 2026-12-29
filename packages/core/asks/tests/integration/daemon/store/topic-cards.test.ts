/**
 * THE TOPIC CARDS with 200 open topics, ten of them full size, on a real `asks.sqlite`: the cut with `more` and the true total, and the time
 * of the first and the second read. The small rows are the unit tier's (`unit/daemon/topics/topic-cards.test.ts`).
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
const cards = async (query: { ferret?: string } = {}) => await topics.topicCards('asks', query);

describe('200 open topics', () => {
  test('more than 200 open topics: 200 are shown, "more" says so, and what waits is never the part that is cut', async () => {
    const before = (await cards()).cards.length;
    // TEN of them full size (tabs of 390,000 characters together), the rest small.
    const big = [
      { id: 's', title: 'Status', type: 'status', body: `Big one. ${'x'.repeat(190_000)}` },
      { id: 'n', title: 'Notes', type: 'summary', body: 'y'.repeat(200_000) },
    ];
    for (let made = before; made < TOPIC_CARDS_LIMIT + 5; made += 1)
      await topic(`Filler ${String(made)}`, made >= TOPIC_CARDS_LIMIT - 5 ? big : []);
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
});
