import { expect, test } from 'bun:test';
import { CALLER, FakeEmbedder, started } from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK PERF: what the voiceprint adds to the end of a turn, on the real clock (fake embedder and engine: this is the
 * plumbing, not TitaNet). The last embed runs beside the decode, so a 30 ms embed beside a 30 ms decode must not make the verdict
 * 30 ms later than the words. Correctness is `tests/unit/daemon/stream-speaker.test.ts`.
 */
test('a 30 ms embed beside a 30 ms decode: the verdict is ready when the words are (under 15 ms later)', async () => {
  let decodeEnded = 0;
  const fake = new FakeEmbedder();
  fake.delayMs = 30;
  const { r } = await started({
    speaker: fake,
    decode: async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
      decodeEnded = performance.now();
    },
  });
  fake.voice = CALLER;
  await r.talk(4_000, true);
  // Keep the phone talking (the stream needs its echoes) until the verdict is logged, for at most two seconds.
  for (let at = 0; at < 50 && !r.logs.some(line => line.fields?.verdict !== undefined); at += 1) await r.talk(200);
  const judged = r.logs.find(line => line.fields?.verdict !== undefined);
  expect(judged).toBeDefined();
  const added = (judged?.at ?? 0) - decodeEnded;
  console.log(`speaker lock: verdict ${added.toFixed(1)} ms after the words (embed 30 ms, decode 30 ms)`);
  expect(added).toBeLessThan(15);
});
