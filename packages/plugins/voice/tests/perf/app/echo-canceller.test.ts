import { expect, test } from 'bun:test';
import { sliceClockMs } from '@ferretry/std/testing/slice-clock';
import { createEchoCanceller, ECHO_RATE } from '../../../app/lib/stream/echo-canceller.ts';

/**
 * Perf tier: the page's echo canceller runs on the page's main thread for as long as voice mode listens, so it must stay cheap on
 * a phone too. Budget on this box: under 10 ms of CPU per second of audio once the JIT has run the same work (a phone is a guess:
 * 3 to 5 times slower).
 */
const SECONDS = 20;
const make = (): { ref: Float32Array; mic: Float32Array } => {
  let state = 5;
  const random = (): number => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return (state / 2 ** 31) * 2 - 1;
  };
  const ref = new Float32Array(SECONDS * ECHO_RATE);
  let high = 0;
  let low = 0;
  for (let index = 0; index < ref.length; index += 1) {
    high = 0.7 * high + 0.3 * random();
    low = 0.95 * low + 0.05 * random();
    const time = index / ECHO_RATE;
    ref[index] =
      0.3 *
      (0.55 + 0.45 * Math.sin(2 * Math.PI * 3.7 * time) * Math.sin(2 * Math.PI * 0.9 * time + 1)) *
      (high + 2 * low);
  }
  const delay = Math.round(0.07 * ECHO_RATE);
  const mic = new Float32Array(ref.length);
  for (let index = delay; index < mic.length; index += 1) mic[index] = 0.5 * (ref[index - delay] as number);
  return { ref, mic };
};
const pass = (mic: Float32Array, ref: Float32Array): number => {
  const canceller = createEchoCanceller();
  const started = performance.now();
  for (let from = 0; from + 2048 <= mic.length; from += 2048)
    canceller.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
  return (performance.now() - started) / SECONDS;
};

test('costs under 10 ms of CPU per second of audio, delay estimates and re-warms included', () => {
  const { ref, mic } = make();
  pass(mic, ref);
  const best = Math.min(pass(mic, ref), pass(mic, ref), pass(mic, ref));
  expect(best).toBeLessThan(10);
});

/**
 * No single audio callback carries the delay search (review 3398: a whole search was 38–64 ms on one callback at 4x CPU
 * slowdown). It is spread over blocks, so the longest call stays within a few times an ordinary one; the old whole-search call
 * was about nine times. Measured as a ratio so a slower machine does not change the verdict, and each call is timed on the shared slice clock (wall
 * minus the time the host kept the thread off a CPU), so a runner that preempts one call does not read as a slow call.
 */
test('the longest call costs under 5 times an average one: the delay search is spread, never done in one callback', () => {
  const { ref, mic } = make();
  const worstRatio = (): number => {
    const canceller = createEchoCanceller();
    let worst = 0;
    let total = 0;
    let calls = 0;
    for (let from = 0; from + 2048 <= mic.length; from += 2048) {
      const started = sliceClockMs();
      canceller.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
      const spent = sliceClockMs() - started;
      worst = Math.max(worst, spent);
      total += spent;
      calls += 1;
    }
    return worst / (total / calls);
  };
  worstRatio();
  const ratios = [worstRatio(), worstRatio(), worstRatio()].sort((a, b) => a - b);
  expect(ratios[1] as number).toBeLessThan(5);
});
