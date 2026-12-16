import { describe, expect, test } from 'bun:test';
import { TurnEmbedding, type TurnVoice } from '../../../daemon/lib/speaker/turn-embedding.ts';
import { EMBEDDING_WINDOWS } from '../../../daemon/lib/speaker/thresholds.ts';

const RATE = 16_000;
const seconds = (count: number): Float32Array => new Float32Array(Math.round(count * RATE)).fill(0.1);

/** An embedder that records every call and answers on demand (or at once). */
function fakeEmbedder(options: { manual?: boolean } = {}) {
  const calls: { seconds: number; started: number }[] = [];
  const waiting: (() => void)[] = [];
  let inflight = 0;
  let peak = 0;
  return {
    calls,
    get peak() {
      return peak;
    },
    /** Answers every embed that waits. */
    release: () => {
      for (const answer of waiting.splice(0)) answer();
    },
    pending: () => waiting.length,
    embed: async (samples: Float32Array): Promise<Float32Array> => {
      calls.push({ seconds: samples.length / RATE, started: calls.length });
      inflight += 1;
      peak = Math.max(peak, inflight);
      if (options.manual === true) await new Promise<void>(resolve => waiting.push(resolve));
      else await Promise.resolve();
      inflight -= 1;
      return Float32Array.of(1, 0);
    },
  };
}

const flush = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('a turn is embedded while the person talks', () => {
  test('nothing is embedded before the first second and a half of audio; the first window is cut there', async () => {
    const fake = fakeEmbedder();
    const turn = new TurnEmbedding(fake.embed);
    turn.push(seconds(1));
    await flush();
    expect(fake.calls).toEqual([]);
    turn.push(seconds(EMBEDDING_WINDOWS.earlySeconds - 1 + 0.1));
    await flush();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.seconds).toBeCloseTo(EMBEDDING_WINDOWS.earlySeconds + 0.1, 2);
  });

  test('then in windows of about three seconds, never two embeds at once', async () => {
    const fake = fakeEmbedder({ manual: true });
    const turn = new TurnEmbedding(fake.embed);
    for (let step = 0; step < 40; step += 1) turn.push(seconds(0.2)); // 8 s heard while the first embed has not answered
    await flush();
    expect(fake.calls).toHaveLength(1);
    fake.release();
    await flush();
    // What waited (about 6.4 s) is one window now; the rule is one in flight, not a fixed size.
    expect(fake.calls).toHaveLength(2);
    expect(fake.peak).toBe(1);
    fake.release();
    await flush();
  });

  test('a provisional voice exists once the first window is back, and the open turn is not slowed', async () => {
    const fake = fakeEmbedder();
    const seen: TurnVoice[] = [];
    const turn = new TurnEmbedding(fake.embed, voice => seen.push(voice));
    expect(turn.provisional()).toBeUndefined();
    turn.push(seconds(2));
    await flush();
    expect(seen).toHaveLength(1);
    expect(turn.provisional()?.seconds).toBeCloseTo(2, 2);
  });

  test('at the end only the remainder is embedded', async () => {
    const fake = fakeEmbedder();
    const turn = new TurnEmbedding(fake.embed);
    turn.push(seconds(2)); // the early window
    await flush();
    turn.push(seconds(1.2)); // not enough for a window
    const voice = await turn.finish(seconds(0.3));
    expect(fake.calls.map(call => Math.round(call.seconds * 10) / 10)).toEqual([2, 1.5]);
    expect(voice?.seconds).toBeCloseTo(3.5, 2);
  });

  test('a remainder under a second is replaced by the last second and a half, overlapping, weighted by what is new', async () => {
    const fake = fakeEmbedder();
    const turn = new TurnEmbedding(fake.embed);
    turn.push(seconds(2));
    await flush();
    const voice = await turn.finish(seconds(0.4));
    expect(fake.calls.map(call => Math.round(call.seconds * 10) / 10)).toEqual([2, 1.5]);
    expect(voice?.seconds).toBeCloseTo(2.4, 2);
  });

  test('a turn that was short all along is embedded whole', async () => {
    const fake = fakeEmbedder();
    const turn = new TurnEmbedding(fake.embed);
    const voice = await turn.finish(seconds(0.7));
    expect(fake.calls.map(call => Math.round(call.seconds * 10) / 10)).toEqual([0.7]);
    expect(voice?.seconds).toBeCloseTo(0.7, 2);
  });

  test('no audio is no voice', async () => {
    const fake = fakeEmbedder();
    expect(await new TurnEmbedding(fake.embed).finish(new Float32Array(0))).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });

  test('the utterance voice is the duration-weighted mean of its windows, normalised', async () => {
    const answers = [Float32Array.of(1, 0), Float32Array.of(0, 1)];
    let at = 0;
    const turn = new TurnEmbedding(async () => answers[at++] ?? Float32Array.of(0, 1));
    turn.push(seconds(3)); // first window, 3 s, voice (1, 0)
    await flush();
    const voice = await turn.finish(seconds(1)); // 1 s, voice (0, 1)
    const [x = 0, y = 0] = voice?.embedding ?? [];
    expect(x / y).toBeCloseTo(3, 4);
    expect(Math.hypot(x, y)).toBeCloseTo(1, 5);
  });

  test('waits for the embed in flight rather than starting a second', async () => {
    const fake = fakeEmbedder({ manual: true });
    const turn = new TurnEmbedding(fake.embed);
    turn.push(seconds(2));
    await flush();
    const finished = turn.finish(seconds(2));
    await flush();
    expect(fake.calls).toHaveLength(1);
    fake.release();
    await flush();
    fake.release();
    expect((await finished)?.seconds).toBeCloseTo(4, 2);
    expect(fake.peak).toBe(1);
  });

  test('an embedder that fails makes finish fail, with nothing of the audio in it', async () => {
    const turn = new TurnEmbedding(async () => {
      throw new Error('model gone');
    });
    turn.push(seconds(2));
    await flush();
    await expect(turn.finish(seconds(1))).rejects.toThrow('model gone');
  });

  test('a cancelled turn embeds nothing more and reports nothing', async () => {
    const fake = fakeEmbedder({ manual: true });
    const seen: TurnVoice[] = [];
    const turn = new TurnEmbedding(fake.embed, voice => seen.push(voice));
    turn.push(seconds(2));
    await flush();
    turn.cancel();
    turn.push(seconds(5));
    fake.release();
    await flush();
    expect(seen).toEqual([]);
    expect(fake.calls).toHaveLength(1);
  });
});
