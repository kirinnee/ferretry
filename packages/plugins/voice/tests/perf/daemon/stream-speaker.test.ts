import { expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import { CALLER, FakeEmbedder, started, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK PERF: what the voiceprint adds to the end of a turn, on the real clock (fake embedder and engine: this is the
 * plumbing, not TitaNet). The last embed runs beside the decode, so a 30 ms embed beside a 30 ms decode must not make the verdict
 * 30 ms later than the words. Correctness is `tests/unit/daemon/stream-speaker.test.ts`.
 *
 * Each scenario costs 0.4-0.9 s of real waiting (the embed and decode delays ARE the scenario, so there is no smaller fixture:
 * halving them would halve the 15 ms and 60 ms budgets against the same timer jitter), so each is run 11 times and judged by
 * the p90 of the 11 (`callProblems`, owner rule 2026-12-17: a perf test asserts a percentile, never the max of one sample).
 * Budgets are unchanged. A run's answers (a verdict was logged, exactly one) are asserted on every call.
 */
const CALLS = P90_CALLS;
/** 11 runs of up to a second each: bun's own 5 s per-test default is not enough. */
const TEST_TIMEOUT_MS = 60_000;

/** One run of the 30 ms / 30 ms scenario: how long after the words the verdict was logged. */
const verdictLag = async (): Promise<number> => {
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
  // The silence that ends the turn, a step at a time with real time passing between, as in `endOfTurn` below: the embed and the
  // decode take 30 real ms each, and the stream's own clock costs none.
  for (let at = 0; at < 150 && !r.logs.some(line => line.fields?.verdict !== undefined); at += 1) {
    await r.talk(40);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const judged = r.logs.find(line => line.fields?.verdict !== undefined);
  expect(judged).toBeDefined();
  return (judged?.at ?? 0) - decodeEnded;
};

test(
  'a 30 ms embed beside a 30 ms decode: the verdict is ready when the words are (under 15 ms later)',
  async () => {
    const lags: number[] = [];
    for (let call = 0; call < CALLS; call += 1) lags.push(await verdictLag());
    console.log(`speaker lock: verdict after the words (embed 30 ms, decode 30 ms): ${describeCalls(lags, 15)}`);
    expect(callProblems(lags, 15)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

/**
 * THE LATENCY TAIL (rhodes measured lock ON against OFF: median +0 ms, p95 +241 ms). The end of a turn must pay only the embed's
 * excess over the decode: the last window and the stage-2 stretch start AT speech end, in parallel with each other and with the
 * decode, and are never queued behind a window in flight. A 120 ms embed beside a 100 ms decode may therefore add about 20 ms;
 * the old order (the last window, then the stretch, after the windows in flight) added 140 and more.
 */
const endOfTurn = async (speech: number) => {
  const fake = new FakeEmbedder();
  let slow = false;
  const decodes: { start: number; end: number }[] = [];
  const { r } = await started({
    speaker: fake,
    decode: async () => {
      if (!slow) return;
      const at = { start: performance.now(), end: 0 };
      decodes.push(at);
      await new Promise(resolve => setTimeout(resolve, 100));
      at.end = performance.now();
    },
  });
  await turn(r, fake, CALLER); // locked on the caller; every embed so far was instant
  fake.voice = CALLER;
  await r.talk(speech, true);
  const starts: number[] = [];
  fake.onEmbed = () => starts.push(performance.now());
  slow = true;
  fake.delayMs = 120;
  const verdicts = () => r.logs.filter(line => line.fields?.verdict !== undefined);
  const judgedBefore = verdicts().length;
  // The silence that ends the turn, a step at a time with real time passing between (the stream's clock runs far faster than
  // the embeds, and the end of a turn has a budget on that clock).
  for (let at = 0; at < 150 && verdicts().length === judgedBefore; at += 1) {
    await r.talk(40);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const final = decodes.at(-1) ?? { start: 0, end: 0 };
  const added = (verdicts().at(-1)?.at ?? Number.NaN) - final.end;
  return { added, starts: starts.map(at => at - final.start), judged: verdicts().length - judgedBefore };
};

/** However long the person spoke (which decides whether a window was in flight when speech ended), the end adds the excess only. */
test.each([3_600, 4_000, 4_400, 4_600])(
  'a 120 ms embed beside a 100 ms decode adds only the excess (speech of %i ms): both embeds start at the end of speech',
  async speech => {
    const added: number[] = [];
    const startOffsets: number[] = [];
    for (let call = 0; call < CALLS; call += 1) {
      const done = await endOfTurn(speech);
      expect(done.judged).toBe(1);
      added.push(done.added);
      // How far from the decode's start the nearest embed started: the stretch began with the decode (the last window too,
      // when the audio needs one), never after it. No embed at all is a failure (infinitely far).
      startOffsets.push(Math.min(Number.POSITIVE_INFINITY, ...done.starts.map(at => Math.abs(at))));
    }
    console.log(
      `speaker lock (embed 120 ms, decode 100 ms, speech ${speech} ms): verdict after the words ${describeCalls(added, 60)}; nearest embed start ${describeCalls(startOffsets, 25)}`,
    );
    expect(callProblems(startOffsets, 25)).toEqual([]);
    // 20 ms of excess and a margin for a loaded machine; two embeds one after the other would be 140 and more.
    expect(callProblems(added, 60)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);
