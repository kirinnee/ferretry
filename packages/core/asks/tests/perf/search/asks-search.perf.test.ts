import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { callProblems, describeCalls } from '@ferretry/std/testing/gaps';
import { type AsksApiV2, AskSearchQuerySchema } from '../../../contract/v2/index.ts';
import { searchPlans } from '../../../daemon/find/search.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';

/**
 * THE AGENDA SEARCH BENCH (Work wiring E22): 2,000 agendas, each with a body and two tabs, in the REAL `asks.sqlite` on its REAL
 * worker thread, searched through the REAL `AskSearch` (index, masking and judgement included).
 * The gate is the shared verdict on timed calls (`@ferretry/std/testing/gaps`): a p90 within 50 ms and no call at 10x it,
 * for EACH kind of query by itself (a kind that is slow every time must not hide among the others), and no answer is `partial`:
 * a search gives up at 400 ms, so its time alone would never show a stall; the plan names the full-text index.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/search/asks-search.perf.test.ts
 */
const AGENDAS = 2_000;
/** E22b: topics (their tabs in the document) and the agendas written on them are in the set too. */
const TOPICS = 200;
const BUDGET_MS = 50;
const CALLS = 200;
const WARMUP = 30;
const WORDS = Array.from({ length: 400 }, (_, n) => `word${n}`);

let rig: AsksRig;
let search: NonNullable<AsksApiV2['search']>;
let firstTopic = '';

beforeAll(async () => {
  rig = await asksRig({ secrets: ['sk-live-0123456789abcdef'] });
  const api = rig.service().view('plugin-a');
  for (let n = 1; n <= AGENDAS; n += 1) {
    const pick = (offset: number): string => WORDS[(n * 7 + offset * 13) % WORDS.length] as string;
    await api.raise(
      {
        kind: 'yesno',
        title: `Agenda ${pick(0)} ${pick(1)} number${n}`,
        why: `why ${pick(2)} ${pick(3)} ${pick(4)} and some more words to make it a real body`.repeat(5),
        raisedBy: 'daemon',
        tabs: [
          { name: 'Plan', body: `the plan ${pick(5)} ${pick(6)} `.repeat(40) },
          { name: 'Notes', body: `notes ${pick(7)} `.repeat(40) },
        ],
      },
      { requestId: `perf-${n}` },
    );
  }
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: (() => 'unavailable') as never,
  });
  for (let n = 1; n <= TOPICS; n += 1) {
    const made = await topics.createTopic(
      'plugin-a',
      {
        topic: {
          title: `Topic ${WORDS[n % WORDS.length] as string} number${n}`,
          premise: 'the premise of a long running record',
          context: '',
          tabs: [
            {
              id: 'status',
              title: 'Status',
              type: 'status',
              body: `status ${WORDS[(n * 3) % WORDS.length] as string} `.repeat(60),
            },
            {
              id: 'notes',
              title: 'Notes',
              type: 'notes',
              body: `tabword${n} notes ${WORDS[(n * 5) % WORDS.length] as string} `.repeat(60),
            },
          ],
        },
        urgency: 1,
      },
      { requestId: `perf-topic-${n}` },
    );
    if (n === 1) firstTopic = made.id;
    await topics.createAgenda(
      'plugin-a',
      {
        agenda: {
          title: `Agenda on topic ${n}`,
          topic: made.id,
          premise: 'why this agenda',
          context: '',
          whereWeAre: 'where we are',
          rounds: [{ action: { type: 'got-it' }, after: `afterword${n} ${WORDS[(n * 11) % WORDS.length] as string}` }],
          links: { tasks: [], artifacts: [] },
        },
        urgency: 1,
      } as never,
      { requestId: `perf-topic-agenda-${n}` },
    );
  }
  // Seed and measure through the SAME service and its one index job, with one fixture vault.
  if (api.search === undefined) throw new Error('the seeding service has no search');
  search = api.search;
  await rig.service().settled();
  const ready = await search({ q: 'numb', limit: 1 });
  expect(ready).not.toHaveProperty('building');
  expect(ready.partial).toBe(false);
  expect(
    (await rig.store().rows<{ n: number }>({ sql: 'SELECT count(*) AS n FROM asks_fts_dirty LIMIT 1', params: [] }))[0]
      ?.n,
  ).toBe(0);
}, 600_000);
afterAll(async () => await rig.dispose());

describe('the agenda search at 2,000 agendas and 200 topics with their agendas', () => {
  test('answers a word, two words, a prefix and a filtered search at p90 <= 50 ms', async () => {
    const queries = [
      { q: 'word12' },
      { q: 'word12 word33' },
      { q: 'numb' },
      { q: 'plan word5', state: 'open' },
      { q: 'notes', closedSince: '2000-01-01T00:00:00.000Z' },
      // The two objects: a tab word of a topic, a round word of an agenda, and a topic with its agendas.
      { q: 'tabword7', kind: 'topic' },
      { q: 'afterword9', kind: 'agenda' },
      { q: 'topic', topic: firstTopic },
    ];
    const samples = queries.map((): number[] => []);
    let partial = 0;
    for (let n = 0; n < WARMUP + CALLS; n += 1) {
      const started = performance.now();
      // The whole window of candidates (300), read, authorized, masked and judged: not only the index statement.
      const answer = await search({ ...(queries[n % queries.length] as object), limit: 300 } as never);
      if (n >= WARMUP) samples[n % queries.length]?.push(performance.now() - started);
      if (answer.partial) partial += 1;
    }
    for (const [at, kind] of samples.entries())
      console.log(
        `GATE agenda search p90, ${JSON.stringify(queries[at])}: ${describeCalls(kind, BUDGET_MS)} (budget ${String(BUDGET_MS)} ms)`,
      );
    expect(
      samples.flatMap((kind, at) => callProblems(kind, BUDGET_MS).map(why => `${JSON.stringify(queries[at])}: ${why}`)),
    ).toEqual([]);
    expect(partial).toBe(0);
  });

  test('plans every statement through the full-text index, never a scan of the asks', async () => {
    for (const query of [
      {},
      { state: 'open' },
      { closedSince: 'x' },
      { named: 'A5' },
      { topic: 'lead/A5' },
      { topic: 'A5' },
      { kind: 'topic' },
      { kind: 'agenda', topic: 'A5', state: 'open' },
      { caller: 'sub' },
    ]) {
      const plans = searchPlans(
        AskSearchQuerySchema.parse({ q: 'word1', ...query }),
        ['word1'],
        'caller' in query ? { boards: ['sub'], wardens: ['w'] } : undefined,
      );
      for (const plan of [plans.page, ...(plans.named === undefined ? [] : [plans.named])]) {
        const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${plan.sql}`, plan.params);
        const text = answered.ok ? answered.value.map(row => row.detail).join('\n') : '';
        expect(text).toContain('VIRTUAL TABLE INDEX');
        expect(text).not.toMatch(/SCAN asks\b/u);
      }
    }
  });
});
