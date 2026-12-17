import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AskSearchQuerySchema } from '../../../contract/v2/index.ts';
import { AskSearch, searchPlans } from '../../../daemon/find/search.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';
import { vaultLikeRedaction } from '../../support/daemon/vault-like-scope.ts';

/**
 * THE AGENDA SEARCH BENCH (Work wiring E22): 2,000 agendas, each with a body and two tabs, in the REAL `asks.sqlite` on its REAL
 * worker thread, searched through the REAL `AskSearch` (index, masking and judgement included). The gate is a p99 of 50 ms per
 * query, and the plan names the full-text index.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/search/asks-search.perf.test.ts
 */
const AGENDAS = 2_000;
const P99_MS = 50;
const CALLS = 200;
const WARMUP = 30;
const WORDS = Array.from({ length: 400 }, (_, n) => `word${n}`);

let rig: AsksRig;
let search: AskSearch;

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
  search = new AskSearch({
    store: rig.store(),
    clock: {
      now: () => '2030-01-01T00:00:00.000Z',
      nowMs: () => Date.now(),
      after: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    },
    redaction: vaultLikeRedaction(rig.secrets),
  });
  // The index is made before a search is timed: the job masks and writes in the background, a search never waits for it.
  search.kick();
  await search.settled();
}, 600_000);
afterAll(async () => await rig.dispose());

const p99Of = (samples: readonly number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))] as number;

describe('the agenda search at 2,000 agendas', () => {
  test('answers a word, two words, a prefix and a filtered search at p99 <= 50 ms', async () => {
    const queries = [
      { q: 'word12' },
      { q: 'word12 word33' },
      { q: 'numb' },
      { q: 'plan word5', state: 'open' },
      { q: 'notes', closedSince: '2000-01-01T00:00:00.000Z' },
    ];
    const samples: number[] = [];
    for (let n = 0; n < WARMUP + CALLS; n += 1) {
      const started = performance.now();
      // The whole window of candidates (300), read, authorized, masked and judged: not only the index statement.
      await search.search({ ...(queries[n % queries.length] as object), limit: 300 } as never);
      if (n >= WARMUP) samples.push(performance.now() - started);
    }
    const p99 = p99Of(samples);
    console.log(`GATE agenda search p99: ${p99.toFixed(2)} ms (limit ${String(P99_MS)})`);
    expect(p99).toBeLessThanOrEqual(P99_MS);
  });

  test('plans every statement through the full-text index, never a scan of the asks', async () => {
    for (const query of [
      {},
      { state: 'open' },
      { closedSince: 'x' },
      { named: 'A5' },
      { topic: 'lead/A5' },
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
