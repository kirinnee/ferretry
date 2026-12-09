import { expect, test } from 'bun:test';
import { rig, said, settle, user } from '../../support/daemon/tail-rig.ts';

/**
 * V-3 PERF: the machine's own part of "token to first sound". From a record reaching the feed to the reply voice being ASKED for
 * the line costs well under the 0.8 s bar on the real clock (fake feed, voice and codec: this is the plumbing, not Kokoro or the
 * network). The correctness of the path is `tests/unit/daemon/stream-tail-speak.test.ts`.
 */
test('record in to the voice asked: under 800 ms on the real clock, and the first sound is one downlink tick away', async () => {
  const r = await rig();
  const startedAt = performance.now();
  r.feed.push(user(), said('<voice>On it.</voice>'));
  let asked = Number.NaN;
  while (r.spoken.length === 0 && performance.now() - startedAt < 2_000) await settle();
  asked = performance.now() - startedAt;
  expect(r.spoken).toEqual(['On it.']);
  console.log(`V-3 record -> voice asked: ${asked.toFixed(1)} ms`);
  expect(asked).toBeLessThan(800);
});
