import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AskFindQuery, type AskId, parseFindQuery } from '../../../contract/v2/index.ts';
import {
  planAskExists,
  planDelta,
  planMessages,
  planRange,
  planTabChunk,
  planTabFrom,
  planVersions,
} from '../../../daemon/find/plans.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';
import { ask, readerOf } from '../../support/daemon/find-rig.ts';
import { idleWindow } from './idle-probe.ts';
import { seedAsks, TOTAL_ASKS } from './seed.ts';

/**
 * THE ASKS WORK BENCH (M1, PLAN §7 + §9): 100,000 asks in the REAL `asks.sqlite` on its REAL worker thread, read through the
 * REAL Find reader and the service's own `show`, with the budgets of the design as gates. It changes no product code.
 *
 * Seeding: the real store builds the schema in an empty file; the rows go in with ONE transaction (`seed.ts`), then the real
 * store is opened again on that file. Every number is a wall-clock time from the caller's side, worker round trip included.
 * Each gate prints `GATE <name>: <value> (limit <x>)`; RESULTS.md records a run.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/work/asks-work.perf.test.ts
 */

const P99_MS = 50;
const PAGE_BYTES = 16 * 1024;
const PAGE = 25;
const CALLS = 200;
const WARMUP = 30;
const IDLE_CPU_PCT = 0.2;
/** 30 s: a thread's time moves in 10 ms ticks, so a shorter window cannot resolve 0.2 % (= 60 ms). */
const IDLE_MS = Number(process.env.FY_BENCH_IDLE_MS ?? 30_000);

const p99Of = (samples: readonly number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] as number;
};
const p50Of = (samples: readonly number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)] as number;
const fixed = (value: number): string => value.toFixed(2);

/** Runs `call` WARMUP times unmeasured, then CALLS times timed; returns the p50 and p99 in ms. */
async function timed(call: (n: number) => Promise<unknown>): Promise<{ p50: number; p99: number }> {
  for (let n = 0; n < WARMUP; n += 1) await call(n);
  const samples: number[] = [];
  for (let n = 0; n < CALLS; n += 1) {
    const started = performance.now();
    await call(n);
    samples.push(performance.now() - started);
  }
  return { p50: p50Of(samples), p99: p99Of(samples) };
}

const gate = (name: string, value: number, limit: number, unit: string): void => {
  console.log(`GATE ${name}: ${fixed(value)} ${unit} (limit ${String(limit)})`);
  expect(value).toBeLessThanOrEqual(limit);
};

let home = '';
let rig: AsksRig;
let lastId = 0;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-asks-work-'));
  const empty = await asksRig({ home });
  const path = empty.path;
  await empty.dispose();
  const started = performance.now();
  lastId = seedAsks(path).lastId;
  console.log(`SEED ${String(lastId)} asks in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  rig = await asksRig({ home });
}, 600_000);

afterAll(async () => {
  await rig?.dispose();
  await rm(home, { recursive: true, force: true });
});

describe('100k asks', () => {
  test('the seed is what the bench says it is', async () => {
    expect(lastId).toBe(TOTAL_ASKS);
    const counts = await rig
      .db()
      .read<{ state: string; n: number }>('SELECT state, count(*) AS n FROM asks GROUP BY state');
    if (!counts.ok) throw new Error('count failed');
    expect(counts.value.reduce((sum, row) => sum + row.n, 0)).toBe(TOTAL_ASKS);
  });

  test('Find: the first page (25 rows) p99 <= 50 ms, and its size <= 16 KiB', async () => {
    const reader = readerOf(rig);
    const first = await reader.find('plugin-a', { limit: PAGE });
    expect(first.rows).toHaveLength(PAGE);
    expect(first.next).not.toBeNull();
    const bytes = Buffer.byteLength(JSON.stringify(first), 'utf8');
    const { p50, p99 } = await timed(() => reader.find('plugin-a', { limit: PAGE }));
    console.log(`GATE find first page p50: ${fixed(p50)} ms`);
    gate('find first page p99', p99, P99_MS, 'ms');
    gate('find first page size', bytes / 1024, PAGE_BYTES / 1024, 'KiB');
    const second = await reader.find('plugin-a', { limit: PAGE, cursor: first.next as string });
    expect(second.rows).toHaveLength(PAGE);
    const deeper = await timed(() => reader.find('plugin-a', { limit: PAGE, cursor: first.next as string }));
    gate('find second page p99', deeper.p99, P99_MS, 'ms');
  }, 120_000);

  test('Find: the other shapes (one ferret, one card, closed states, urgency order, a reference) p99 <= 50 ms', async () => {
    const reader = readerOf(rig);
    const shapes: readonly [string, AskFindQuery][] = [
      ['answered', { state: ['answered'] }],
      ['archived', { state: ['archived'] }],
      ['all states', { state: ['open', 'answered', 'dismissed', 'archived'] }],
      ['by urgency', { sort: '-urgency' }],
      ['one ferret', { in: 'ferret:s17' }],
      ['one card', { in: 'task:F12' }],
      ['type filter', { type: ['yesno', 'permission'] }],
      ['machine-own', { in: 'machine-own' }],
      ['reference', { search: '^A777', state: ['open', 'answered', 'dismissed', 'archived'] }],
    ];
    for (const [name, query] of shapes) {
      const { p99 } = await timed(() => reader.find('plugin-a', { ...query, limit: PAGE }));
      gate(`find ${name} p99`, p99, P99_MS, 'ms');
    }
  }, 300_000);

  test('Find: a since= delta p99 <= 50 ms', async () => {
    const reader = readerOf(rig);
    // The change log's head moves with real writes (each raise commits one change): the delta a client holding page one asks for.
    const view = rig.service().view('plugin-a');
    for (let n = 0; n < 30; n += 1) await view.raise(ask(n), { requestId: `bench-head-${String(n)}` });
    const head = await reader.find('plugin-a', { limit: PAGE });
    expect(head.version).toBeGreaterThanOrEqual(30);
    for (const behind of [1, 10, 30]) {
      const since = head.version - behind;
      const delta = await reader.find('plugin-a', { limit: PAGE, since });
      expect(delta.reset).toBeUndefined();
      expect(delta.rows.length).toBeLessThanOrEqual(behind);
      const { p99 } = await timed(() => reader.find('plugin-a', { limit: PAGE, since }));
      gate(`find since= (${String(behind)} changes behind) p99`, p99, P99_MS, 'ms');
    }
  }, 120_000);

  test('show: a point read by ^A p99 <= 50 ms', async () => {
    const service = rig.service();
    let spread = 1;
    const { p99 } = await timed(async () => {
      // A different ask on every call, across every state of the file.
      spread = (spread * 48_271) % (TOTAL_ASKS - 1);
      const found = await service.show(`A${String(spread + 1)}` as AskId);
      expect(found).toBeDefined();
    });
    gate('show by ^A p99', p99, P99_MS, 'ms');
  }, 120_000);

  test('EXPLAIN QUERY PLAN: no Find shape scans the asks table', async () => {
    const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
      const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
      if (!answered.ok) throw new Error(`explain failed: ${answered.error.kind}`);
      return answered.value.map(row => row.detail);
    };
    // Any `SCAN` of a table or of a whole index is a walk of every row (a sub-select's own rows are its LIMIT's business).
    const scans = (plan: readonly string[]): string[] =>
      plan.filter(line => /^SCAN (?!\(subquery|.*subquery)/u.test(line));
    const shapes: readonly [string, AskFindQuery][] = [
      ['default', {}],
      ['by time, oldest first', { sort: 'at' }],
      ['by urgency', { sort: '-urgency' }],
      ['type filter', { type: ['yesno', 'permission'] }],
      ['ferret', { in: 'ferret:s1' }],
      ['task', { in: 'task:F12' }],
      ['loop', { in: 'loop:L3' }],
      ['machine-own', { in: 'machine-own' }],
      ['me', { in: 'me' }],
      ['machine', { in: 'machine' }],
      ['raise key', { key: 'gate:F9:1' }],
      ['reference', { search: '^A12' }],
      ['words', { search: 'signing' }],
    ];
    const now = '2030-01-01T00:00:00.000Z';
    const found: string[] = [];
    let checked = 0;
    for (const state of ['open', 'answered', 'dismissed', 'archived'] as const)
      for (const [name, query] of shapes)
        for (const cursor of [undefined, { urgency: 1, at: now, id: 5 }]) {
          const plan = planRange(parseFindQuery({ ...query, state: [state] }), state, 'plugin-a', now, cursor);
          const lines = await planOf(plan.sql, plan.params);
          checked += 1;
          if (scans(lines).length > 0)
            found.push(`${state} · ${name}${cursor ? ' · cursor' : ''}: ${scans(lines).join(' | ')}`);
        }
    const others = [
      planDelta([1, 2, 3], parseFindQuery({ in: 'ferret:s1', type: ['yesno'], key: 'k' }), 'plugin-a'),
      planDelta([1], parseFindQuery({ in: 'task:F1' }), 'plugin-a'),
      planDelta([1, 2], parseFindQuery({ in: 'me', search: 'words' }), 'plugin-a'),
      planDelta([1], parseFindQuery({ search: '^A12' }), 'plugin-a'),
      planAskExists(1),
      planTabFrom(1, -1),
      planTabChunk(1, 0, 1, 1_000),
      planMessages(1, 0, 101),
      planVersions(1, 0, 101),
    ];
    for (const plan of others) {
      const lines = await planOf(plan.sql, plan.params);
      checked += 1;
      if (scans(lines).length > 0) found.push(`${plan.sql.slice(0, 60)}: ${scans(lines).join(' | ')}`);
    }
    console.log(`GATE explain: ${String(checked)} shapes checked, ${String(found.length)} with a SCAN`);
    for (const line of found) console.log(`  SCAN ${line}`);
    expect(found).toEqual([]);
  }, 120_000);

  test('idle: the seeded store with nothing happening uses <= 0.2% CPU (main thread + workers) over the window', async () => {
    // Nothing is asked of the store: its worker holds 100k asks open and the main thread holds nothing that grows.
    const idle = await idleWindow(IDLE_MS);
    for (const line of idle.threads) console.log(`  idle thread ${line}`);
    console.log(
      `GATE idle CPU, whole process (reported): ${idle.processPct.toFixed(3)} % over ${String(Math.round(idle.wallMs / 1000))} s`,
    );
    if (idle.daemonPct === undefined)
      console.log('GATE idle CPU: no per-thread times on this OS; not gated here (Linux gates it)');
    else gate('idle CPU, main thread + workers', idle.daemonPct, IDLE_CPU_PCT, '%');
  }, 120_000);

  // TODO(R1): R1 (archive sweep of asks; PR not merged yet) shrinks an archived ask's versions and moves rows; tiffiny adds the
  // archived-asks case after it merges: 1M archived asks beside the 100k live ones, Find first page / since= / show by ^A of an
  // ARCHIVED ask all p99 <= 50 ms, and EXPLAIN again. `seed.ts` takes any state mix, so the case is one more seed call.
  test.skip('archived asks: 1M archived asks keep Find, since= and show within the gates (needs R1)', () => undefined);
});
