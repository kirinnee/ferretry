import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callProblems, describeCalls } from '@ferretry/std/testing/gaps';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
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
import { ARCHIVED_BENCH_TOTAL, ARCHIVED_MIX, seedAsks, TOTAL_ASKS } from './seed.ts';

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

/** The budget of every timed call below; the p90 of the calls must be within it (a p99 over it only warns). */
const BUDGET_MS = 50;
const PAGE_BYTES = 16 * 1024;
const PAGE = 25;
/** 101 calls: the p90 that blocks is stable, and the reported p99 is a real p99 (the max below 101). */
const CALLS = 101;
const WARMUP = 30;
const IDLE_CPU_PCT = 0.2;
/** 30 s: a thread's time moves in 10 ms ticks, so a shorter window cannot resolve 0.2 % (= 60 ms). */
const IDLE_MS = Number(process.env.FY_BENCH_IDLE_MS ?? 30_000);

const p50Of = (samples: readonly number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)] as number;
const fixed = (value: number): string => value.toFixed(2);

/** Runs `call` WARMUP times unmeasured, then CALLS times timed; returns the p50 and every sample, for `judge`. */
async function timed(call: (n: number) => Promise<unknown>): Promise<{ p50: number; samples: number[] }> {
  for (let n = 0; n < WARMUP; n += 1) await call(n);
  const samples: number[] = [];
  for (let n = 0; n < CALLS; n += 1) {
    const started = performance.now();
    await call(n);
    samples.push(performance.now() - started);
  }
  return { p50: p50Of(samples), samples };
}

/** The shared perf verdict on a series of timed calls (`@ferretry/std/testing/gaps`): a p90 within the budget and nothing at 10x it; the p99 is only reported. */
const judge = (name: string, samples: readonly number[]): void => {
  console.log(`GATE ${name}: ${describeCalls(samples, BUDGET_MS)} (budget ${String(BUDGET_MS)} ms)`);
  expect(callProblems(samples, BUDGET_MS)).toEqual([]);
};

const gate = (name: string, value: number, limit: number, unit: string): void => {
  console.log(`GATE ${name}: ${fixed(value)} ${unit} (limit ${String(limit)})`);
  expect(value).toBeLessThanOrEqual(limit);
};

/** Every Find shape's `EXPLAIN QUERY PLAN` on `db`: how many were checked and which have a SCAN of a table or a whole index. */
async function explainScans(db: WorkerDb): Promise<{ checked: number; found: string[] }> {
  const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
    const answered = await db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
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
  return { checked, found };
}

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

  test('Find: the first page (25 rows) p90 <= 50 ms, and its size <= 16 KiB', async () => {
    const reader = readerOf(rig);
    const first = await reader.find('plugin-a', { limit: PAGE });
    expect(first.rows).toHaveLength(PAGE);
    expect(first.next).not.toBeNull();
    const bytes = Buffer.byteLength(JSON.stringify(first), 'utf8');
    const { p50, samples } = await timed(() => reader.find('plugin-a', { limit: PAGE }));
    console.log(`GATE find first page p50: ${fixed(p50)} ms`);
    judge('find first page p90', samples);
    gate('find first page size', bytes / 1024, PAGE_BYTES / 1024, 'KiB');
    const second = await reader.find('plugin-a', { limit: PAGE, cursor: first.next as string });
    expect(second.rows).toHaveLength(PAGE);
    const deeper = await timed(() => reader.find('plugin-a', { limit: PAGE, cursor: first.next as string }));
    judge('find second page p90', deeper.samples);
  }, 120_000);

  test('Find: the other shapes (one ferret, one card, closed states, urgency order, a reference) p90 <= 50 ms', async () => {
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
      const { samples } = await timed(() => reader.find('plugin-a', { ...query, limit: PAGE }));
      judge(`find ${name} p90`, samples);
    }
  }, 300_000);

  test('Find: a since= delta p90 <= 50 ms', async () => {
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
      const { samples } = await timed(() => reader.find('plugin-a', { limit: PAGE, since }));
      judge(`find since= (${String(behind)} changes behind) p90`, samples);
    }
  }, 120_000);

  test('show: a point read by ^A p90 <= 50 ms', async () => {
    const service = rig.service();
    let spread = 1;
    const { samples } = await timed(async () => {
      // A different ask on every call, across every state of the file.
      spread = (spread * 48_271) % (TOTAL_ASKS - 1);
      const found = await service.show(`A${String(spread + 1)}` as AskId);
      expect(found).toBeDefined();
    });
    judge('show by ^A p90', samples);
  }, 120_000);

  test('EXPLAIN QUERY PLAN: no Find shape scans the asks table', async () => {
    const { checked, found } = await explainScans(rig.db());
    console.log(`GATE explain: ${String(checked)} shapes checked, ${String(found.length)} with a SCAN`);
    for (const line of found) console.log(`  SCAN ${line}`);
    expect(found).toEqual([]);
  }, 120_000);

  test('idle: the seeded store with nothing happening uses <= 0.2% CPU (main thread + workers) over the window', async () => {
    // The raises above started the agenda's search index job over the 100k asks of this seed (a file of an earlier version has no index): that
    // one-time fill is work, not idleness, and is measured by its own bench (asks-index-fill.perf.test.ts). Idle starts when it is done.
    await rig.service().settled();
    // Nothing is asked of the store: its worker holds 100k asks open and the main thread holds nothing that grows.
    const idle = await idleWindow(IDLE_MS);
    for (const line of idle.threads) console.log(`  idle thread ${line}`);
    console.log(
      `GATE idle CPU, whole process (reported): ${idle.processPct.toFixed(3)} % over ${String(Math.round(idle.wallMs / 1000))} s`,
    );
    if (idle.daemonPct === undefined)
      console.log('GATE idle CPU: no per-thread times on this OS; not gated here (Linux gates it)');
    else gate('idle CPU, main thread + workers', idle.daemonPct, IDLE_CPU_PCT, '%');
  }, 600_000);
});

/**
 * THE ARCHIVED-ASKS CASE (M1b, PLAN §7 R1): the 100k of above plus 500,000 more ARCHIVED asks, each in the shape R1's sweep
 * leaves (`seed.ts` `r1Archive`: the row stays in `asks`, `version` one up, ONE kept `ask_versions` row). Its own file, its own
 * store and worker, so the gates above keep their numbers. The same gates: Find's default (open) first page, the archived list
 * and its cursor page, `since=`, and `show` of a random ARCHIVED ask, all p90 <= 50 ms; then EXPLAIN again.
 */
describe('500k archived asks beside the 100k', () => {
  let bigHome = '';
  let big: AsksRig;
  let bigLast = 0;
  let firstArchived = 0;
  /** The seed's shape, counted by a direct read-only handle BEFORE the rig reopens the file: the product worker answers in order within a 2 s deadline, so a 600k-row count there would starve the gates behind it on a cold runner. */
  let seedShape: {
    byState: Record<string, number>;
    versions: number;
    oneEach: number;
    v3: number;
  } = { byState: {}, versions: 0, oneEach: 0, v3: 0 };

  beforeAll(async () => {
    bigHome = await mkdtemp(join(tmpdir(), 'fy-asks-work-archived-'));
    const empty = await asksRig({ home: bigHome });
    const path = empty.path;
    await empty.dispose();
    const started = performance.now();
    const seeded = seedAsks(path, { mix: ARCHIVED_MIX, r1Archive: true });
    bigLast = seeded.lastId;
    firstArchived = seeded.firstIdOf.archived;
    const seedMs = performance.now() - started;
    const size = (await stat(path)).size;
    console.log(
      `SEED ${String(bigLast)} asks (${String(bigLast - firstArchived + 1)} archived, R1 shape) in ${(seedMs / 1000).toFixed(1)} s; file ${(size / 1024 ** 3).toFixed(2)} GiB`,
    );
    const direct = new Database(path, { readonly: true });
    try {
      const states = direct.query('SELECT state, count(*) AS n FROM asks GROUP BY state').all() as {
        state: string;
        n: number;
      }[];
      const shape = direct
        .query(
          `SELECT (SELECT count(*) FROM ask_versions) AS versions,
                  (SELECT count(*) FROM (SELECT ask_id FROM ask_versions GROUP BY ask_id HAVING count(*) = 1)) AS oneEach,
                  (SELECT count(*) FROM asks WHERE state = 'archived' AND version = 3) AS v3`,
        )
        .get() as { versions: number; oneEach: number; v3: number };
      seedShape = { byState: Object.fromEntries(states.map(row => [row.state, row.n])), ...shape };
    } finally {
      direct.close();
    }
    big = await asksRig({ home: bigHome });
    // One untimed read: the cold page cache of a fresh runner is not charged to the first gate.
    await readerOf(big).find('plugin-a', { limit: PAGE });
  }, 900_000);

  afterAll(async () => {
    await big?.dispose();
    await rm(bigHome, { recursive: true, force: true });
  });

  test('the seed is R1 shaped: archived rows keep their words, version 3, and exactly one version row each', async () => {
    expect(bigLast).toBe(ARCHIVED_BENCH_TOTAL);
    const archived = bigLast - 70_000;
    expect(seedShape.byState).toEqual({ open: 5_000, answered: 40_000, dismissed: 25_000, archived });
    expect({ versions: seedShape.versions, oneEach: seedShape.oneEach, v3: seedShape.v3 }).toEqual({
      versions: archived,
      oneEach: archived,
      v3: archived,
    });
  });

  test('Find: the default first page and the archived list, first and cursor page, p90 <= 50 ms and <= 16 KiB', async () => {
    const reader = readerOf(big);
    const open = await reader.find('plugin-a', { limit: PAGE });
    expect(open.rows).toHaveLength(PAGE);
    expect(open.next).not.toBeNull();
    const openTimed = await timed(() => reader.find('plugin-a', { limit: PAGE }));
    console.log(`GATE 500k find first page (open view) p50: ${fixed(openTimed.p50)} ms`);
    judge('500k find first page (open view) p90', openTimed.samples);
    gate('500k find first page size', Buffer.byteLength(JSON.stringify(open), 'utf8') / 1024, PAGE_BYTES / 1024, 'KiB');

    const archived = await reader.find('plugin-a', { limit: PAGE, state: ['archived'] });
    expect(archived.rows).toHaveLength(PAGE);
    expect(archived.rows.every(row => row.state === 'archived')).toBe(true);
    expect(archived.next).not.toBeNull();
    const archivedTimed = await timed(() => reader.find('plugin-a', { limit: PAGE, state: ['archived'] }));
    judge('500k find archived first page p90', archivedTimed.samples);
    gate(
      '500k find archived first page size',
      Buffer.byteLength(JSON.stringify(archived), 'utf8') / 1024,
      PAGE_BYTES / 1024,
      'KiB',
    );
    const cursor = archived.next as string;
    const second = await reader.find('plugin-a', { limit: PAGE, state: ['archived'], cursor });
    expect(second.rows).toHaveLength(PAGE);
    const secondTimed = await timed(() => reader.find('plugin-a', { limit: PAGE, state: ['archived'], cursor }));
    judge('500k find archived cursor page p90', secondTimed.samples);
  }, 300_000);

  test('Find: a since= delta p90 <= 50 ms', async () => {
    const reader = readerOf(big);
    const view = big.service().view('plugin-a');
    for (let n = 0; n < 30; n += 1) await view.raise(ask(n), { requestId: `bench-head-archived-${String(n)}` });
    const head = await reader.find('plugin-a', { limit: PAGE });
    expect(head.version).toBeGreaterThanOrEqual(30);
    for (const behind of [1, 10, 30]) {
      const since = head.version - behind;
      const delta = await reader.find('plugin-a', { limit: PAGE, since });
      expect(delta.reset).toBeUndefined();
      expect(delta.rows.length).toBeLessThanOrEqual(behind);
      const { samples } = await timed(() => reader.find('plugin-a', { limit: PAGE, since }));
      judge(`500k find since= (${String(behind)} changes behind) p90`, samples);
    }
  }, 300_000);

  test('show: a point read by ^A of a random ARCHIVED ask p90 <= 50 ms', async () => {
    const service = big.service();
    const archivedCount = bigLast - firstArchived + 1;
    let spread = 1;
    const { samples } = await timed(async () => {
      spread = (spread * 48_271) % (archivedCount - 1);
      const id = firstArchived + spread;
      const found = await service.show(`A${String(id)}` as AskId);
      expect(found?.state).toBe('archived');
    });
    judge('500k show by ^A (archived) p90', samples);
  }, 300_000);

  test('EXPLAIN QUERY PLAN on the 500k file: no Find shape scans', async () => {
    const { checked, found } = await explainScans(big.db());
    console.log(`GATE 500k explain: ${String(checked)} shapes checked, ${String(found.length)} with a SCAN`);
    for (const line of found) console.log(`  SCAN ${line}`);
    expect(found).toEqual([]);
  }, 300_000);
});
