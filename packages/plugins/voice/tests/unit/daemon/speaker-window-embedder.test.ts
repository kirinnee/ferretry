import { describe, expect, test } from 'bun:test';
import { WindowEmbedder, type EmbeddedWindow } from '../../../daemon/lib/speaker/window-embedder.ts';
import { nextTurn } from '../../support/turns.ts';

const RATE = 16_000;
/** Audio whose value is its own index in seconds, so a window's contents say where it was cut. */
const clip = (seconds: number, from = 0): Float32Array =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, index) => from + index / RATE);

function fake(options: { manual?: boolean } = {}) {
  const calls: { seconds: number; first: number }[] = [];
  const waiting: (() => void)[] = [];
  let inflight = 0;
  let peak = 0;
  return {
    calls,
    get peak() {
      return peak;
    },
    release: () => {
      for (const answer of waiting.splice(0)) answer();
    },
    embed: async (samples: Float32Array): Promise<Float32Array> => {
      calls.push({ seconds: samples.length / RATE, first: samples[0] ?? 0 });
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
  for (let round = 0; round < 8; round += 1) await nextTurn();
};

describe('a turn is embedded in sliding windows while the person talks', () => {
  test('a window of 1.5 s every 0.75 s, each cut as soon as its audio is heard', async () => {
    const embedder = fake();
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    turn.push(clip(1.4));
    await flush();
    expect(embedder.calls).toEqual([]);
    turn.push(clip(2.4, 1.4)); // 3.8 s heard
    await flush();
    // Windows start at 0, 0.75, 1.5 and 2.25 s (the last one ends at 3.75 s).
    expect(embedder.calls.map(call => call.first)).toEqual([0, 0.75, 1.5, 2.25].map(value => expect.closeTo(value, 3)));
    expect(embedder.calls.every(call => Math.abs(call.seconds - 1.5) < 1e-6)).toBe(true);
    expect(seen.map(window => [window.startMs, window.endMs])).toEqual([
      [0, 1_500],
      [750, 2_250],
      [1_500, 3_000],
      [2_250, 3_750],
    ]);
  });

  test('a window reports the new audio it is the first to cover', async () => {
    const embedder = fake();
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    turn.push(clip(3));
    await flush();
    expect(seen.map(window => window.seconds)).toEqual([1.5, 0.75, 0.75]);
  });

  test('never two embeds at once, and the windows come back in order', async () => {
    const embedder = fake({ manual: true });
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    turn.push(clip(6));
    await flush();
    expect(embedder.calls).toHaveLength(1);
    for (let step = 0; step < 6; step += 1) {
      embedder.release();
      await flush();
    }
    expect(embedder.peak).toBe(1);
    expect(seen.map(window => window.startMs)).toEqual(
      [0, 750, 1_500, 2_250, 3_000, 3_750, 4_500].slice(0, seen.length),
    );
    expect(seen.length).toBeGreaterThanOrEqual(5);
  });
});

describe('the end of a turn', () => {
  test('audio no window covered gets a last window: the end of the turn, overlapping', async () => {
    const embedder = fake();
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    turn.push(clip(2.25)); // windows at 0 and 0.75: covered to 2.25 s
    await flush();
    await turn.finish(clip(0.5, 2.25)); // 2.75 s: 0.5 s not covered
    expect(seen.map(window => [window.startMs, window.endMs])).toEqual([
      [0, 1_500],
      [750, 2_250],
      [1_250, 2_750],
    ]);
    expect(seen.at(-1)?.seconds).toBeCloseTo(0.5, 3);
  });

  test('a tail under 0.3 s is not worth a window', async () => {
    const embedder = fake();
    const turn = new WindowEmbedder(embedder.embed, () => undefined);
    turn.push(clip(2.25));
    await flush();
    await turn.finish(clip(0.2, 2.25));
    expect(embedder.calls).toHaveLength(2);
  });

  test('a turn shorter than one window is one window of all it has', async () => {
    const embedder = fake();
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    await turn.finish(clip(0.7));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ startMs: 0, endMs: 700 });
    expect(seen[0]?.seconds).toBeCloseTo(0.7, 3);
  });

  test('no audio, no window', async () => {
    const embedder = fake();
    await new WindowEmbedder(embedder.embed, () => undefined).finish(new Float32Array(0));
    expect(embedder.calls).toEqual([]);
  });

  test('waits for the embed in flight rather than starting a second', async () => {
    const embedder = fake({ manual: true });
    const turn = new WindowEmbedder(embedder.embed, () => undefined);
    turn.push(clip(1.6));
    await flush();
    let done = false;
    const finished = turn.finish(clip(0.1, 1.6)).then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    embedder.release();
    await flush();
    embedder.release();
    await flush();
    await finished;
    expect(embedder.peak).toBe(1);
  });

  test('an embedder that fails makes finish fail, with nothing of the audio in it', async () => {
    const turn = new WindowEmbedder(
      async () => {
        throw new Error('model gone');
      },
      () => undefined,
    );
    turn.push(clip(2));
    await flush();
    await expect(turn.finish(clip(1, 2))).rejects.toThrow('model gone');
  });

  test('a cancelled turn embeds nothing more and reports nothing', async () => {
    const embedder = fake({ manual: true });
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    turn.push(clip(2));
    await flush();
    turn.cancel();
    turn.push(clip(5, 2));
    embedder.release();
    await flush();
    expect(seen).toEqual([]);
    expect(embedder.calls).toHaveLength(1);
  });
});

describe('a turn too short to embed', () => {
  test('under 0.3 s of audio is not embedded at all (no window, no failure)', async () => {
    const embedder = fake();
    const seen: EmbeddedWindow[] = [];
    const windows = new WindowEmbedder(embedder.embed, window => seen.push(window));
    windows.push(clip(0.2));
    await windows.finish(new Float32Array(0));
    expect(embedder.calls).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe('the end of a turn does not wait behind the window in flight', () => {
  test('the last window starts at once, beside the one in flight, and the windows still come back in order', async () => {
    const queued = fake({ manual: true });
    const now = fake({ manual: true });
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(queued.embed, window => seen.push(window), undefined, now.embed);
    turn.push(clip(1.6)); // the first window is in flight and never answers until released
    await flush();
    expect(queued.calls).toHaveLength(1);
    const finished = turn.finish(clip(1.4, 1.6)); // 3.0 s: two more windows are waiting
    await flush();
    // The last window (1.5 s to 3.0 s) is already being embedded, through the immediate path, not queued behind the first.
    expect(now.calls).toHaveLength(1);
    expect(now.calls[0]?.first).toBeCloseTo(1.5, 3);
    // The window waiting at 0.75 s starts within a hop of the last one: the last covers it, so it is never embedded.
    now.release();
    await flush();
    expect(seen).toEqual([]); // reported in order: after the one in flight
    queued.release();
    await flush();
    await finished;
    expect(queued.calls).toHaveLength(1);
    expect(seen.map(window => [window.startMs, window.endMs])).toEqual([
      [0, 1_500],
      [1_500, 3_000],
    ]);
    expect(seen.reduce((sum, window) => sum + window.seconds, 0)).toBeCloseTo(3, 3);
  });

  test('a long backlog keeps its coverage: waiting windows far from the last one still run, in order, beside it', async () => {
    const queued = fake();
    const now = fake();
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(queued.embed, window => seen.push(window), undefined, now.embed);
    turn.push(clip(1.6));
    await turn.finish(clip(3.4, 1.6)); // 5.0 s
    expect(seen.map(window => window.startMs)).toEqual([0, 750, 1_500, 2_250, 3_500]);
    expect(now.calls).toHaveLength(1);
    expect(seen.reduce((sum, window) => sum + window.seconds, 0)).toBeCloseTo(5, 3);
  });

  test('a turn whose audio is all covered embeds nothing more at its end', async () => {
    const embedder = fake();
    const turn = new WindowEmbedder(embedder.embed, () => undefined);
    turn.push(clip(2.25));
    await flush();
    await turn.finish(new Float32Array(0));
    expect(embedder.calls).toHaveLength(2);
  });

  test('every window carries its level in dB, full scale 0', async () => {
    const embedder = fake();
    const seen: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(embedder.embed, window => seen.push(window));
    await turn.finish(new Float32Array(24_000).fill(0.1));
    expect(seen[0]?.levelDb).toBeCloseTo(-20, 3);
  });
});
