import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaneCategory } from '../../../contract/index.ts';
import { COLUMN_LIST } from '../../../daemon/adapters/store/board-db-sql.ts';
import {
  archivedAmongSql,
  cardsByIdSql,
  childPageSql,
  ferretPageSql,
  lanePageSql,
  LANE_COUNTS_SQL,
  scanSql,
} from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { callProblems, describeCalls } from '@ferretry/std/testing/gaps';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { PROJECT } from '../../support/board.ts';
import { idleWindow } from './idle-probe.ts';
import { LANES, seedCards } from './seed.ts';

/**
 * THE BOARD WORK BENCH (M1, PLAN §7 + §9): 100,000 live cards, then 1,000,000 ARCHIVED rows beside them, in the REAL `board.sqlite`
 * on its REAL worker thread, read through the REAL store (`lanePage`, `get`), with the budgets of the design as gates. It changes no
 * product code.
 *
 * Seeding: the real store builds the schema in an empty file; the rows go in with one transaction per call and the store's own
 * row shaping (`seed.ts`), then the real store is opened again on that file. Every number is a wall-clock time from the caller's
 * side, worker round trip included. Each gate prints `GATE <name>: <value> (limit <x>)`; RESULTS.md records a run.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 900000 packages/plugins/board/tests/perf/work/board-work.perf.test.ts
 */

/** The budget of every timed call below; the p90 of the calls must be within it (a p99 over it only warns). */
const BUDGET_MS = 50;
const PAGE = 25;
/**
 * The bench's own row totals walk every row (5.6 GB at 1.1M): they check the seed, so they are not on the 2 s call
 * deadline. With a cold disk cache the walk took 103 s on a test server (0.2 s warm): the B4 "count failed".
 */
const SEED_CHECK = { deadlineMs: 300_000 };
/** 101 calls: the p90 that blocks is stable, and the reported p99 is a real p99 (the max below 101). */
const CALLS = 101;
const WARMUP = 30;
const LIVE = 100_000;
const ARCHIVED = 1_000_000;
const IDLE_CPU_PCT = 0.2;
/** 30 s: a thread's time moves in 10 ms ticks, so a shorter window cannot resolve 0.2 % (= 60 ms). */
const IDLE_MS = Number(process.env.FY_BENCH_IDLE_MS ?? 30_000);

const sorted = (samples: readonly number[]): number[] => [...samples].sort((a, b) => a - b);
const p50Of = (samples: readonly number[]): number => sorted(samples)[Math.floor(samples.length / 2)] as number;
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

let home = '';
let rig: BoardDbRig;
let path = '';
let lastLive = 0;
let firstArchived = 0;

const reopen = async (): Promise<void> => {
  rig = await boardDbRig(home, { realTime: true });
};

/** The board file's path: the worker creates it in the state folder under the temp home. */
const boardFile = async (): Promise<string> => {
  for await (const found of new Glob('**/board.sqlite').scan({ cwd: home, absolute: true })) return found;
  throw new Error('board.sqlite was not created');
};

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-board-work-'));
  await reopen();
  // The first read opens the worker, which builds the schema in the empty file.
  const opened = await rig.db.read('SELECT count(*) AS n FROM tasks');
  if (!opened.ok) throw new Error('the board file did not open');
  path = await boardFile();
  await rig.dispose();
  const started = performance.now();
  seedCards(path, 1, LIVE, false);
  lastLive = LIVE;
  console.log(`SEED ${String(LIVE)} live cards in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  await reopen();
}, 900_000);

afterAll(async () => {
  await rig?.dispose();
  await rm(home, { recursive: true, force: true });
});

const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
  const answered = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
  if (!answered.ok) throw new Error(`explain failed: ${answered.error.kind}`);
  return answered.value.map(row => row.detail);
};
// Any `SCAN` of a table OR of a whole index is a walk of every row; a SEARCH is a range. (A sub-select's own rows are its LIMIT's business.)
const scans = (plan: readonly string[]): string[] => plan.filter(line => /^SCAN (?!\(subquery|.*subquery)/u.test(line));

const lane = (name: string): { category: LaneCategory; lane: string } => {
  const found = LANES.find(each => each.lane === name);
  if (found === undefined) throw new Error(`no lane ${name}`);
  return { category: found.category, lane: found.lane };
};

/** The lane-page and point-read gates, and the plans: run on the live board, then again beside a million archived rows. */
async function gates(stage: string): Promise<void> {
  const { store } = rig;
  for (const { lane: name } of LANES) {
    const ref = { project: PROJECT, ...lane(name) };
    const first = await store.lanePage(ref, { limit: PAGE });
    expect(first.cards).toHaveLength(PAGE);
    expect(first.next).not.toBeNull();
    const { p50, samples } = await timed(() => store.lanePage(ref, { limit: PAGE }));
    console.log(`GATE ${stage} lane page ${name} p50: ${fixed(p50)} ms`);
    judge(`${stage} lane page ${name} p90`, samples);
    const after = first.next as NonNullable<typeof first.next>;
    const second = await timed(() => store.lanePage(ref, { limit: PAGE, after }));
    judge(`${stage} lane page ${name} (second page) p90`, second.samples);
  }
  const steps = await store.lanePage({ project: PROJECT, ...lane('new'), visibility: 'private' }, { limit: PAGE });
  expect(steps.cards.length).toBeGreaterThan(0);
  const privateLane = await timed(() =>
    store.lanePage({ project: PROJECT, ...lane('new'), visibility: 'private' }, { limit: PAGE }),
  );
  judge(`${stage} private lane page p90`, privateLane.samples);

  let spread = 1;
  const get = await timed(async () => {
    // A different live card on every call, across the whole board (never the same page twice).
    spread = (spread * 48_271) % (lastLive - 1);
    const found = await store.get(`F${String(spread + 1)}` as never);
    expect(found).toBeDefined();
  });
  console.log(`GATE ${stage} GET one card p50: ${fixed(get.p50)} ms`);
  judge(`${stage} GET one card p90`, get.samples);

  // The lane counts a board header takes: NOT one of the design's gates (it names the lane page and the card), so it is
  // reported, a few calls only, and never fails the bench. It reads every live public card of the project (see RESULTS.md).
  const countTimes: string[] = [];
  for (let n = 0; n < 3; n += 1) {
    const started = performance.now();
    try {
      await store.laneCounts(PROJECT);
      countTimes.push(`${fixed(performance.now() - started)} ms`);
    } catch (error) {
      countTimes.push(
        `FAILED after ${fixed(performance.now() - started)} ms (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
  console.log(`INFO ${stage} lane counts (3 calls, no gate): ${countTimes.join(', ')}`);
  console.log(`INFO ${stage} lane counts plan: ${(await planOf(LANE_COUNTS_SQL, [PROJECT])).join(' | ')}`);

  // The "closed, not shown" number every board read takes, for one project and for the whole machine.
  for (const [name, scope] of [
    ['project', { project: PROJECT }],
    ['machine', {}],
  ] as const) {
    expect(await store.closedCount(scope)).toBeGreaterThan(0);
    const closed = await timed(() => store.closedCount(scope));
    console.log(`GATE ${stage} closed count ${name} p50: ${fixed(closed.p50)} ms`);
    judge(`${stage} closed count ${name} p90`, closed.samples);
  }

  const found: string[] = [];
  let checked = 0;
  const check = async (name: string, sql: string, params: readonly unknown[]): Promise<void> => {
    const lines = await planOf(sql, params);
    checked += 1;
    if (scans(lines).length > 0) found.push(`${name}: ${scans(lines).join(' | ')}`);
  };
  const keyed = [100, 100, '2026-07-01T00:00:00.000Z', 100, '2026-07-01T00:00:00.000Z', 'F000000100'];
  for (const visibility of ['public', 'private'] as const) {
    await check(`lane page ${visibility}`, lanePageSql(false, 26, visibility), [PROJECT, 'active', 'doing']);
    await check(`lane page ${visibility} (keyed)`, lanePageSql(true, 26, visibility), [
      PROJECT,
      'active',
      'doing',
      ...keyed,
    ]);
  }
  await check('children', childPageSql(false, 26), ['F1']);
  await check('children (keyed)', childPageSql(true, 26), ['F1', 'F50']);
  await check('ferret page', ferretPageSql(2, false, 26), ['s1', 's2', 's1', 's2']);
  await check('ferret page (keyed)', ferretPageSql(2, true, 26), ['s1', 's2', 'F5', 's1', 's2', 'F5']);
  await check('lane counts', LANE_COUNTS_SQL, [PROJECT]);
  await check('one card', `SELECT ${COLUMN_LIST}, version FROM tasks WHERE id = ? LIMIT 1`, ['F1']);
  await check('cards by id', cardsByIdSql(3), ['F1', 'F2', 'F3']);
  await check('archived among', archivedAmongSql(3), ['F1', 'F2', 'F3']);
  await check('scan open', scanSql('open', 500), ['F000000000']);
  await check('scan all', scanSql('all', 500), ['F000000000']);
  await check(
    'events (structural)',
    'SELECT card_id, seq, data FROM card_events WHERE card_id = ? AND bulk = 0 ORDER BY seq DESC LIMIT 60',
    ['F1'],
  );
  await check(
    'events (newest)',
    'SELECT card_id, seq, data FROM card_events WHERE card_id = ? ORDER BY seq DESC LIMIT 5',
    ['F1'],
  );
  await check('links of a card', 'SELECT kind, ref, state, state_at FROM card_links WHERE card_id = ? LIMIT 500', [
    'F1',
  ]);
  await check('links by ref', 'SELECT card_id FROM card_links WHERE kind = ? AND ref = ? LIMIT 500', ['pr', 'x']);
  console.log(`GATE ${stage} explain: ${String(checked)} shapes checked, ${String(found.length)} with a SCAN`);
  for (const line of found) console.log(`  SCAN ${line}`);
  expect(found).toEqual([]);
  // A card the store could not read is dropped from a page: a seed the schema refuses would make every gate above pass on nothing.
  expect(rig.warnings).toEqual([]);
}

describe('100k cards', () => {
  test('the seed is what the bench says it is', async () => {
    const counted = await rig.db.read<{ n: number; archived: number }>(
      'SELECT count(*) AS n, count(archived_at) AS archived FROM tasks',
      [],
      SEED_CHECK,
    );
    if (!counted.ok) throw new Error(`count failed: ${JSON.stringify(counted.error)}`);
    expect(counted.value[0]).toEqual({ n: LIVE, archived: 0 });
  });

  test('lane page (25 rows) p90 <= 50 ms, GET one card p90 <= 50 ms, EXPLAIN shows no SCAN', async () => {
    await gates('live');
  }, 300_000);

  test('idle: the seeded store with nothing happening uses <= 0.2% CPU (main thread + workers) over the window', async () => {
    const idle = await idleWindow(IDLE_MS);
    for (const line of idle.threads) console.log(`  idle thread ${line}`);
    console.log(
      `GATE idle CPU, whole process (reported): ${idle.processPct.toFixed(3)} % over ${String(Math.round(idle.wallMs / 1000))} s`,
    );
    if (idle.daemonPct === undefined)
      console.log('GATE idle CPU: no per-thread times on this OS; not gated here (Linux gates it)');
    else gate('idle CPU, main thread + workers', idle.daemonPct, IDLE_CPU_PCT, '%');
  }, 120_000);
});

describe('1M archived rows beside the 100k live cards (B4)', () => {
  test('lane page and point read stay within the gates', async () => {
    await rig.dispose();
    const started = performance.now();
    firstArchived = lastLive + 1;
    // Written in slices, so no one transaction holds a million cards.
    for (let from = firstArchived; from < firstArchived + ARCHIVED; from += 250_000)
      seedCards(path, from, 250_000, true);
    console.log(`SEED ${String(ARCHIVED)} archived cards in ${((performance.now() - started) / 1000).toFixed(1)} s`);
    await reopen();
    const counted = await rig.db.read<{ n: number; archived: number }>(
      'SELECT count(*) AS n, count(archived_at) AS archived FROM tasks',
      [],
      SEED_CHECK,
    );
    if (!counted.ok) throw new Error(`count failed: ${JSON.stringify(counted.error)}`);
    expect(counted.value[0]).toEqual({ n: LIVE + ARCHIVED, archived: ARCHIVED });
    await gates('archived');

    // An ARCHIVED card still opens by id (`&F` of an archived card, B4), and fast.
    let spread = 1;
    const archived = await timed(async () => {
      spread = (spread * 48_271) % (ARCHIVED - 1);
      expect(await rig.store.get(`F${String(firstArchived + spread)}` as never)).toBeDefined();
    });
    console.log(`GATE archived GET one ARCHIVED card p50: ${fixed(archived.p50)} ms`);
    judge('archived GET one ARCHIVED card p90', archived.samples);
  }, 900_000);
});
