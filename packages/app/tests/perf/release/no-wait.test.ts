/**
 * D1 of the bad-network plan, as a BUDGET: with the page's word that the link is slow, a page load does not wait for a
 * release list that never answers. (The correctness of the same rule — the check still starts, nothing it trusts moves —
 * is in `tests/unit/release/no-wait.test.ts` and `tests/unit/worker/service-worker.test.ts`.) The load is timed 101
 * times and judged by its p99.
 */
import { expect, test } from 'bun:test';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import { ReleaseKeeper, type ReleaseNetwork } from '../../../src/release/keeper.ts';

const hung: ReleaseNetwork = { get: () => new Promise(() => undefined) };

const keeperWith = (stored: unknown) =>
  new ReleaseKeeper({
    network: hung,
    caches: { put: async () => undefined, get: async () => null, names: async () => [], remove: async () => undefined },
    state: { load: async () => stored, save: async () => undefined },
    compiledKey: 'unused',
    allowUnsigned: false,
    rewrites: [],
    headers: [],
  });

const loadTime = async (stored: unknown): Promise<number> => {
  const keeper = keeperWith(stored);
  const began = performance.now();
  const due = keeper.checkIsDue();
  const check = keeper.update(); // starts, and hangs on the release list
  await keeper.waitForCheck(due, check, ms => new Promise(done => setTimeout(done, ms)));
  return performance.now() - began;
};

const NO_WAIT_BUDGET_MS = 300;

test('noWait: a load is not held by a hung release list (under 300 ms)', async () => {
  // loadTime keeps its own clock (a fresh keeper is built outside it), so each call hands back its own duration.
  const durations: number[] = [];
  for (let call = 0; call < P99_CALLS; call += 1) durations.push(await loadTime({ noWait: true }));
  console.info(describeCalls(durations, NO_WAIT_BUDGET_MS));
  expect(callProblems(durations, NO_WAIT_BUDGET_MS)).toEqual([]);
});

test('control: without it a due check holds the load for its 2.5 s deadline', async () => {
  expect(await loadTime(null)).toBeGreaterThan(2_300);
});
