import { describe, expect, test } from 'bun:test';
import { STREAM_SAMPLE_RATE } from '../../../contract/index.ts';
import type { EchoCanceller } from '../../../app/lib/stream/echo-canceller.ts';
import { type ClockContext, createEchoReference, echoSession } from '../../../app/lib/stream/echo-reference.ts';
import { forgetVoiceOutput, unlockVoiceOutput } from '../../../app/lib/stream/media-output.ts';
import { createReplyPlayer, createVoiceModePlayer, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';
import { outputRig } from '../../support/app/output-env.ts';
import { nextTurn } from '../../support/turns.ts';

const RATE = STREAM_SAMPLE_RATE;

/** A canceller that records the reference it is handed and passes the microphone through. */
function spy() {
  const refs: Float32Array[] = [];
  const calls = { drops: 0, resets: 0 };
  const canceller: EchoCanceller = {
    process: (mic, ref) => {
      refs.push(Float32Array.from(ref));
      return { out: Float32Array.from(mic), echo: 7 };
    },
    stats: () => ({ erleDb: 12.34, delayMs: 41.6, warm: true, seeds: 2 }),
    drop: () => {
      calls.drops += 1;
    },
    reset: () => {
      calls.resets += 1;
    },
  };
  return { canceller, refs, calls };
}

/** A context whose clock and wall-clock stamp the suite controls. */
const clock = (contextTime: number, performanceTime: number, state = 'running'): ClockContext & { state: string } => ({
  currentTime: contextTime,
  state,
  getOutputTimestamp: () => ({ contextTime, performanceTime }),
});

/** One second of 1…n so a sample's value says where in the played sound it is. */
const ramp = (length: number, from = 1): Float32Array => Float32Array.from({ length }, (_, index) => from + index);

describe('the played-sound timeline', () => {
  test('maps the microphone block onto the output clock through both contexts', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    // Output: context second 5 is heard at wall 1000 ms. Microphone: its second 2 is at wall 1000 ms too.
    reference.bind(clock(5, 1000));
    reference.note(ramp(RATE), 5.5);
    const micContext = clock(2, 1000);
    // A 256-sample block is "played" at 2.5 s; it began two blocks (512 samples = 32 ms) before that: mic second 2.468 = wall 1468 ms = output 5.468.
    const playback = 2.5;
    const block = new Float32Array(256);
    const result = reference.cancel(block, micContext, playback);
    expect(result.echo).toBe(7);
    // Output second 5.468 is 0.032 s before the piece starts (5.5): the first 512 samples of the reference are zeros, so the whole block is.
    expect(refs[0]?.every(sample => sample === 0)).toBe(true);
    // The next block (16 ms on, the microphone's sound is continuous) is still before the piece; the one after it began exactly
    // at the piece's start and reads its first samples.
    reference.cancel(block, micContext, playback + 0.016);
    expect(refs[1]?.every(sample => sample === 0)).toBe(true);
    const later = reference.cancel(block, micContext, playback + 0.032);
    expect(later.echo).toBe(7);
    expect(refs[2]?.[0]).toBe(1);
    expect(refs[2]?.[255]).toBe(256);
  });

  test('the fallback clock is currentTime less the output latency, read now', () => {
    const { canceller, refs } = spy();
    let wall = 1000;
    const reference = createEchoReference({ canceller, now: () => wall });
    reference.bind({ currentTime: 10, outputLatency: 0.1, state: 'running' });
    // Heard now: output second 9.9. A piece scheduled at 9.9 starts right now.
    reference.note(ramp(RATE), 9.9);
    const mic: ClockContext = { currentTime: 3, outputLatency: 0, state: 'running' };
    wall = 1000;
    reference.cancel(new Float32Array(256), mic, 3 + (2 * 256) / RATE);
    // The block began (playbackTime - 2 blocks) = 3 s = the mic's "now" = wall 1000 = output 9.9: it reads the piece's first samples.
    expect(refs[0]?.[0]).toBe(1);
  });

  test('a suspended output gives a zero reference', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    const output = clock(5, 1000, 'suspended');
    reference.bind(output);
    reference.note(ramp(RATE), 5);
    reference.cancel(new Float32Array(256), clock(2, 1000), 2.5);
    expect(refs[0]?.every(sample => sample === 0)).toBe(true);
    // No output at all: zeros as well.
    reference.bind(undefined);
    reference.cancel(new Float32Array(256), clock(2, 1000), 2.5);
    expect(refs[1]?.every(sample => sample === 0)).toBe(true);
  });

  test('cut drops what was scheduled after it, keeping what came before', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    reference.bind(clock(5, 1000));
    reference.note(ramp(RATE), 5);
    // Cut half a second in.
    reference.cut(5.5);
    const micContext = clock(2, 1000);
    // A block starting at output 5.4 (mic 2.4 - this is playbackTime 2.4 + 2 blocks) reads 0.1 s of sound, then zeros after the cut.
    reference.cancel(new Float32Array(2048), micContext, 2.4 + (2 * 2048) / RATE);
    const read = refs[0] as Float32Array;
    const start = Math.round(0.4 * RATE);
    expect(read[0]).toBe(start + 1);
    expect(read[Math.round(0.1 * RATE) - 1]).toBeGreaterThan(0);
    expect(read[Math.round(0.1 * RATE) + 5]).toBe(0);
  });

  test('a small clock jitter does not break the timeline; a large jump re-anchors it', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    reference.bind(clock(5, 1000));
    reference.note(ramp(10 * RATE), 5);
    const first = 2.2;
    reference.cancel(new Float32Array(256), clock(2, 1000), first + 0.032);
    // The next block is 1 ms late by the clocks: still continuous with the first (same reads, no skipped sample).
    reference.cancel(new Float32Array(256), clock(2, 1000), first + 0.032 + 256 / RATE + 0.001);
    const a = refs[0] as Float32Array;
    const b = refs[1] as Float32Array;
    expect(Math.abs((b[0] as number) - ((a[255] as number) + 1))).toBeLessThanOrEqual(1);
    // A block 1.468 s after the first is a jump, not jitter: it reads where the clocks say.
    reference.cancel(new Float32Array(256), clock(2, 1000), first + 1.5);
    const c = refs[2] as Float32Array;
    expect((c[0] as number) - (a[0] as number)).toBeCloseTo(1.468 * RATE, -1);
  });

  test('says its counts, and only counts, at the end of a reply: on a cut and when the sound has run out', () => {
    const { canceller } = spy();
    const reported: unknown[] = [];
    const reference = createEchoReference({ canceller, now: () => 1000 });
    const stop = reference.onReplyEnd(counts => reported.push(counts));
    reference.bind({ currentTime: 5, outputLatency: 0, state: 'running' });
    reference.note(ramp(RATE / 2), 5);
    reference.cut(5.2);
    expect(reported).toEqual([{ erleDb: 12.3, delayMs: 42, warm: true }]);
    // A second cut with nothing played since says nothing.
    reference.cut(5.3);
    expect(reported).toHaveLength(1);
    // A reply that plays out: reported once the sound has been over for half a second.
    reference.note(ramp(RATE / 2), 6);
    const output = { currentTime: 6.2, outputLatency: 0, state: 'running' };
    reference.bind(output);
    reference.cancel(new Float32Array(256), { currentTime: 6, state: 'running' }, 6.1);
    expect(reported).toHaveLength(1);
    reference.bind({ currentTime: 7.2, outputLatency: 0, state: 'running' });
    reference.cancel(new Float32Array(256), { currentTime: 7, state: 'running' }, 7.1);
    expect(reported).toHaveLength(2);
    expect(Object.keys(reported[1] as object).sort()).toEqual(['delayMs', 'erleDb', 'warm']);
    // A listener that has stopped hears no more.
    stop();
    reference.note(ramp(RATE / 2), 8);
    reference.cut(8.2);
    expect(reported).toHaveLength(2);
  });

  test('ignores a piece with no samples or a time that is not a number', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    reference.bind(clock(5, 1000));
    reference.note(new Float32Array(0), 5);
    reference.note(ramp(100), Number.NaN);
    reference.cancel(new Float32Array(256), clock(2, 1000), 2.5);
    expect(refs[0]?.every(sample => sample === 0)).toBe(true);
  });

  test('old sound is forgotten once it is well past', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    reference.bind(clock(5, 1000));
    reference.note(ramp(100), 5);
    // The output is now at 20 s: the piece due at 5 s is long past and is dropped on the first block.
    reference.bind(clock(20, 1000));
    reference.cancel(new Float32Array(256), clock(2, 1000), 2.5);
    // Even asked for again on a clock that points back at it, there is nothing left to read.
    reference.bind(clock(5, 1000));
    reference.cancel(new Float32Array(256), clock(2, 1000), 2.5);
    expect(refs[1]?.every(sample => sample === 0)).toBe(true);
  });

  test('played sound is kept a few seconds by time alone: a muted or hidden microphone that never asks does not make it grow', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    const output = {
      currentTime: 0,
      state: 'running',
      getOutputTimestamp: () => ({ contextTime: output.currentTime, performanceTime: 1000 }),
    };
    reference.bind(output);
    // An hour of reply in one-second pieces, the microphone never asking (muted): only the last few seconds are still held.
    for (let second = 0; second < 3600; second += 1) {
      output.currentTime = second;
      reference.note(ramp(RATE, second * RATE), second);
    }
    // Ask about second 100 (long gone) and second 3598 (kept): the first reads nothing, the second reads its sound.
    output.currentTime = 100;
    reference.cancel(new Float32Array(256), clock(2, 1000), 2 + 0.032);
    output.currentTime = 3598;
    reference.cancel(new Float32Array(256), clock(2, 1000), 2 + 0.032);
    expect(refs[0]?.every(sample => sample === 0)).toBe(true);
    expect(refs[1]?.[0]).toBe(3598 * RATE);
  });

  test("drop and reset reach the canceller; reset also forgets the played sound, and a session's end resets it", () => {
    const { canceller, refs, calls } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    reference.bind(clock(5, 1000));
    reference.note(ramp(RATE), 5);
    reference.drop();
    expect(calls).toEqual({ drops: 1, resets: 0 });
    const end = echoSession(() => undefined, reference);
    end();
    expect(calls).toEqual({ drops: 1, resets: 1 });
    reference.cancel(new Float32Array(256), clock(2, 1000), 2.5 + 0.032);
    expect(refs[0]?.every(sample => sample === 0)).toBe(true);
  });
});

/** Which player writes into the page's timeline: the voice-mode one does, Settings › Hear it never does. */
describe('who notes into the timeline', () => {
  const open = async () => ({
    engine: 'wasm' as const,
    decode: async () => new Float32Array(640).fill(0.5),
    close: () => undefined,
  });
  const flush = async (): Promise<void> => {
    for (let round = 0; round < 6; round += 1) await nextTurn();
  };
  const spyReference = () => {
    const log = { bound: 0, noted: [] as { samples: Float32Array; at: number }[], cuts: [] as number[] };
    return {
      log,
      reference: {
        bind: () => {
          log.bound += 1;
        },
        note: (samples: Float32Array, at: number) => void log.noted.push({ samples, at }),
        cut: (at: number) => void log.cuts.push(at),
      },
    };
  };

  test('the voice-mode player binds the page output, notes each piece it schedules and cuts on stop', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    const { log, reference } = spyReference();
    const player = createVoiceModePlayer(open, reference);
    expect(log.bound).toBe(1);
    player.play([Uint8Array.of(1)], 640, 0);
    await flush();
    expect(log.noted).toHaveLength(1);
    expect(log.noted[0]?.samples).toHaveLength(640);
    expect(log.noted[0]?.at).toBeCloseTo(4.15, 5);
    player.stop();
    expect(log.cuts).toEqual([4]);
    forgetVoiceOutput();
  });

  test('a Hear-it player (no listener) plays and stops without telling anyone', async () => {
    const r = outputRig();
    const context = r.environment.createContext() as unknown as PlayerContext;
    const { log } = spyReference();
    const player = createReplyPlayer(context, open);
    player.play([Uint8Array.of(1)], 640, 0);
    await flush();
    player.stop();
    expect(player.scheduled?.()).toBe(1);
    expect(log).toEqual({ bound: 0, noted: [], cuts: [] });
  });
});

describe('the timeline through a pause and through main-thread clock reads (c60)', () => {
  test('clock reads that step 6–9 ms from block to block keep the read point continuous, so the filter can converge', () => {
    const { canceller, refs } = spy();
    const reference = createEchoReference({ canceller, now: () => 0 });
    reference.bind(clock(5, 1000));
    reference.note(ramp(10 * RATE), 5);
    // A main-thread read off by up to ±146 samples (9 ms) on each block, in the c60 probe's repeating six-block pattern.
    const noise = [0, -90, -39, 13, 9, 137, -146];
    for (let index = 0; index < 24; index += 1) {
      const jitter = noise[index % noise.length] as number;
      const mic = clock(2, 1000 + (jitter / RATE) * 1000);
      reference.cancel(new Float32Array(2048), mic, 2.3 + (index * 2048) / RATE);
    }
    // Each block reads on exactly from where the last one ended: not the step (what a 4 ms window did), and not a glide toward it
    // either (a read point that moves by one sample undoes a filter that had taken 40 dB out).
    for (let index = 1; index < refs.length; index += 1) {
      const before = refs[index - 1] as Float32Array;
      const block = refs[index] as Float32Array;
      expect(block[0] as number).toBe((before[2047] as number) + 1);
    }
  });

  test('a suspended output holds the canceller instead of idling it, also for a block heard (in part) before it ran again', () => {
    const suspended: boolean[] = [];
    const { canceller } = spy();
    const holding: EchoCanceller = {
      ...canceller,
      process: (mic, ref, held) => {
        suspended.push(held === true);
        return canceller.process(mic, ref);
      },
    };
    const reference = createEchoReference({ canceller: holding, now: () => 0 });
    // ONE output, as the player has: `suspend` stops its clock, `resume` runs it on from the same point.
    let stamp = { contextTime: 5, performanceTime: 1000 };
    const output = {
      currentTime: 5,
      state: 'running',
      getOutputTimestamp: () => stamp,
    };
    const mic = clock(2, 1000);
    reference.note(ramp(10 * RATE), 4.9);
    reference.bind(output);
    // Running: output second 5 at wall 1000 ms. A block begun at wall 944 ms (output 4.944) is compared.
    reference.cancel(new Float32Array(2048), mic, 2.2);
    // Paused at output 5.1: nothing plays, so nothing is compared, and nothing learned is wiped.
    output.state = 'suspended';
    stamp = { contextTime: 5.1, performanceTime: 1100 };
    reference.cancel(new Float32Array(2048), mic, 3.2);
    // Running again from 5.1 at wall 3100 ms (a 2 s pause). A block begun at wall 3044 ms maps to 5.044, before the clock ran
    // again: it was heard during the pause. One begun at wall 3244 ms (output 5.244) is compared.
    output.state = 'running';
    stamp = { contextTime: 5.1, performanceTime: 3100 };
    reference.cancel(new Float32Array(2048), mic, 4.3);
    reference.cancel(new Float32Array(2048), mic, 4.5);
    expect(suspended).toEqual([false, true, true, false]);
  });
});

describe('the delay the canceller converged on (3454 fix 3)', () => {
  test('is said only once the filter is warm: a cold one says nothing, so a chance correlation is never a path', () => {
    const { canceller } = spy();
    let warm = false;
    const reference = createEchoReference({
      canceller: { ...canceller, stats: () => ({ erleDb: 0, delayMs: 41.6, warm, seeds: 1 }) },
    });
    expect(reference.delayMs()).toBeUndefined();
    warm = true;
    expect(reference.delayMs()).toBe(41.6);
  });
});
