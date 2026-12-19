import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AskId } from '../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';
import { ask, readerOf } from '../../support/daemon/find-rig.ts';
import { ARCHIVED_MIX, seedAsks, TOTAL_ASKS } from './seed.ts';

/**
 * THE ASKS INDEX FILL BENCH (Work wiring E22): a file of an earlier version holds 100,000 asks (or 600,000, 500,000 of them archived)
 * and no search index. The first write after the upgrade starts the index JOB, which marks every ask and then indexes them in batches
 * bounded by WORK; the page of marks it reads, and the marking itself, are bounded by one batch too, so the worker is given back at
 * every step. What a person feels is measured WHILE the job runs: a point read by id, a `since=` delta and a raise (a write: it must
 * never time out behind the job), each p99 <= 50 ms. When the job is done the index answers.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 900000 packages/core/asks/tests/perf/work/asks-index-fill.perf.test.ts
 */
const P99_MS = 50;
const PAGE = 25;
/** Read, delta and raise are each timed this many times at least while the job runs. */
const MIN_SAMPLES = 30;
const PER_TEST_MS = 900_000;
const RAISE_EVERY = 5;
const MAX_RAISES = 3_000;

const p99Of = (samples: readonly number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))] as number;

const homes: string[] = [];
const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
  for (const home of homes) await rm(home, { recursive: true, force: true });
});

const bench = async (label: string, seed: (path: string) => number): Promise<void> => {
  const home = await mkdtemp(join(tmpdir(), 'fy-asks-index-fill-'));
  homes.push(home);
  const empty = await asksRig({ home });
  const { path } = empty;
  await empty.dispose();
  const total = seed(path);
  const rig = await asksRig({ home });
  rigs.push(rig);
  const view = rig.service().view('plugin-a');
  const reader = readerOf(rig);
  // The change log's head, so `since=` has a delta to read (each raise commits one change).
  for (let n = 0; n < 10; n += 1) await view.raise(ask(n), { requestId: `fill-head-${label}-${String(n)}` });
  const head = (await reader.find('plugin-a', { limit: PAGE })).version;
  const reads: number[] = [];
  const deltas: number[] = [];
  const raises: number[] = [];
  const timed = async (into: number[], call: () => Promise<unknown>): Promise<void> => {
    const at = performance.now();
    await call();
    into.push(performance.now() - at);
  };
  // The raise above started the job. Everything below is measured while it runs.
  let running = true;
  const job = rig
    .service()
    .settled()
    .then(() => {
      running = false;
    });
  let spread = 1;
  let n = 100;
  let round = 0;
  while (running) {
    spread = (spread * 48_271) % (total - 1);
    await timed(reads, async () => expect(await rig.service().show(`A${String(spread + 1)}` as AskId)).toBeDefined());
    await timed(deltas, async () =>
      expect((await reader.find('plugin-a', { limit: PAGE, since: head + (n - 100) - 5 })).reset).toBeUndefined(),
    );
    // A raise every fifth round, and no more than the worker keeps request markers for (4,096 a caller): the bench measures the job, not that cap.
    if (round % RAISE_EVERY === 0 && n - 100 < MAX_RAISES) {
      n += 1;
      await timed(raises, async () => await view.raise(ask(n), { requestId: `fill-${label}-${String(n)}` }));
    }
    round += 1;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  await job;
  // The last raise marked one ask more: its own short job is done too before the index is judged.
  await rig.service().settled();
  const stats = (samples: readonly number[]): string =>
    `${String(samples.length)} calls, p99 ${p99Of(samples).toFixed(1)} ms`;
  console.log(
    `GATE asks index fill (${label}): ${String(total)} asks; point read ${stats(reads)}; since= ${stats(deltas)}; raise ${stats(raises)} (limit ${String(P99_MS)} ms)`,
  );
  for (const samples of [reads, deltas, raises]) {
    expect(samples.length).toBeGreaterThanOrEqual(MIN_SAMPLES);
    expect(p99Of(samples)).toBeLessThanOrEqual(P99_MS);
  }
  // Nothing is left behind the index, and the index answers.
  const left = await rig
    .store()
    .rows<{ n: number }>({ sql: 'SELECT count(*) AS n FROM asks_fts_dirty LIMIT 1', params: [] });
  expect(left[0]?.n).toBe(0);
  const found = await rig.service().view('plugin-a').search?.({ q: 'ask', limit: 1 });
  expect(found?.building).toBeUndefined();
};

describe('the asks index fill, bounded by work', () => {
  test(
    '100,000 asks: a point read, a since= delta and a raise answer within 50 ms at p99 while the job runs',
    async () => {
      await bench('100k', path => seedAsks(path).lastId);
      expect(TOTAL_ASKS).toBe(100_000);
    },
    PER_TEST_MS,
  );

  test(
    '600,000 asks, 500,000 of them archived: the same, and no raise times out',
    async () => {
      await bench('600k', path => seedAsks(path, { mix: ARCHIVED_MIX, r1Archive: true }).lastId);
    },
    PER_TEST_MS,
  );
});
