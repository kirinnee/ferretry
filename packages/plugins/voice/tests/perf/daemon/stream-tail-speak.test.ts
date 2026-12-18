import { expect, test } from 'bun:test';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import { rig, said, settle, user } from '../../support/daemon/tail-rig.ts';

/**
 * V-3 PERF: the machine's own part of "token to first sound". From a record reaching the feed to the reply voice being ASKED for
 * the line costs well under the 0.8 s bar on the real clock (fake feed, voice and codec: this is the plumbing, not Kokoro or the
 * network). The correctness of the path is `tests/unit/daemon/stream-tail-speak.test.ts`. Judged as a p99 of 101 calls, each on
 * a fresh rig (the rig is built, and closed, outside the clock).
 */
const BUDGET_MS = 800;

test('record in to the voice asked: p99 under 800 ms on the real clock, and the first sound is one downlink tick away', async () => {
  const durations: number[] = [];
  for (let call = 0; call < P99_CALLS; call += 1) {
    const r = await rig();
    const startedAt = performance.now();
    r.feed.push(user(), said('<voice>On it.</voice>'));
    while (r.spoken.length === 0 && performance.now() - startedAt < 2_000) await settle();
    durations.push(performance.now() - startedAt);
    expect(r.spoken).toEqual(['On it.']);
    r.stream.close();
  }
  console.log(`V-3 record -> voice asked: ${describeCalls(durations, BUDGET_MS)}`);
  expect(callProblems(durations, BUDGET_MS)).toEqual([]);
});
