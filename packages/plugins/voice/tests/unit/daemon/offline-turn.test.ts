import { describe, expect, test } from 'bun:test';
import type { HeardWord } from '../../../contract/index.ts';
import { heardWords } from '../../../daemon/lib/engine/heard-words.ts';
import {
  OfflineTurn,
  settleWindow,
  windowStart,
  type OfflineRuntime,
} from '../../../daemon/lib/engine/offline-turn.ts';

/** The words of a turn on the engines that cannot stream: when the first ones show, how long they keep coming, and how a window is cut by time. */

const RATE = 16_000;
const UNIT = 640; // 40 ms
const unit = new Float32Array(UNIT);

/** A fake whole-take decode that says one numbered word per second of audio it was given, and takes `cost` ms on the fake clock. */
function rig(runtime: OfflineRuntime, cost = () => 10) {
  const clock = { now: 0 };
  const decoded: number[] = [];
  let running = 0;
  let overlap = 0;
  const turn = new OfflineTurn({
    runtime,
    nowMs: () => clock.now,
    abandon: () => undefined,
    transcribe: async samples => {
      decoded.push(samples.length / RATE);
      running += 1;
      overlap = Math.max(overlap, running);
      clock.now += cost();
      running -= 1;
      return { text: `heard ${Math.round(samples.length / RATE)}`, decodeMs: cost(), realTimeFactor: 0 };
    },
  });
  /** Pushes `seconds` of speech in 40 ms units, letting each decode answer between units. */
  const speak = async (seconds: number): Promise<string[]> => {
    const shown: string[] = [];
    for (let at = 0; at < seconds * RATE; at += UNIT) {
      const words = await turn.push(unit);
      if (words !== undefined) shown.push(words);
      await Promise.resolve();
      await Promise.resolve();
    }
    return shown;
  };
  return { turn, speak, decoded, clock, overlap: () => overlap };
}

describe('the interim words of an offline turn', () => {
  test('the first interim words come after 0.6 s of speech, not 1.2 s', async () => {
    const { speak, decoded } = rig('native');
    await speak(0.5);
    expect(decoded).toEqual([]);
    await speak(0.2);
    expect(decoded.length).toBe(1);
    expect(decoded[0]).toBeCloseTo(0.6, 1);
  });

  test('on native the words keep coming for the whole turn: a 14 s turn shows at least 9 interims (no freeze past 5 s)', async () => {
    const { speak, decoded } = rig('native');
    const shown = await speak(14);
    expect(decoded.length).toBeGreaterThanOrEqual(9);
    expect(shown.length).toBeGreaterThanOrEqual(9);
  });

  test("WebAssembly keeps today's 5 s cap: no decode starts after 5 s", async () => {
    const { speak, decoded } = rig('wasm');
    await speak(14);
    expect(decoded.length).toBeGreaterThan(0);
    expect(Math.max(...decoded)).toBeLessThanOrEqual(5.1);
  });

  test('a decode that took over 1 s makes the next tick wait, and decodes are never queued behind a running one', async () => {
    const slow = rig('native', () => 1500);
    await slow.speak(8);
    const fast = rig('native');
    await fast.speak(8);
    expect(slow.decoded.length).toBeLessThan(fast.decoded.length);
    expect(slow.overlap()).toBe(1);
  });

  test('the whole turn is still decoded once at finish', async () => {
    const { turn, speak, decoded } = rig('native');
    await speak(14);
    const before = decoded.length;
    const done = await turn.finish();
    expect(decoded.length).toBe(before + 1);
    expect(decoded.slice(-1)[0]).toBeCloseTo(14, 1);
    expect(done.text).toBe('heard 14');
  });
});

/** Words spoken at the given times (ms from the start of the audio a decode was given), one token each. */
const timed = (text: string, startMs: number, stepMs = 400): HeardWord[] =>
  text.split(' ').map((word, index) => ({
    text: word,
    startMs: startMs + index * stepMs,
    lastMs: startMs + index * stepMs,
    endMs: startMs + index * stepMs + 300,
  }));
const ms = (value: number): number => Math.round((value / 1000) * RATE);

describe('a window is cut by TIME, never matched by text', () => {
  // Words settled up to 20 s into the turn; the window starts a second before, on the 80 ms frame grid.
  const cutAt = ms(20_000);
  const from = windowStart(cutAt);

  test('a window starts one second before the cut, on the decoder frame grid', () => {
    expect(from).toBe(ms(18_960));
    expect(from % ms(80)).toBe(0);
    expect(windowStart(ms(500))).toBe(0);
  });

  test('review 3: a re-worded overlap with a revised tail never repeats the shared phrase', () => {
    const settled = {
      words: 'Please check the proxy before restarting both services and make sure the job'.split(' '),
      cut: cutAt,
    };
    // The window re-hears the settled audio as different words (all before the cut), then goes on.
    const overlap = timed(
      'Could you take a look at the proxy before restarting both services and make sure the job',
      -3_000,
      76,
    );
    const after = timed('ended correctly before noon. Then call Alex.', 1_100);
    const result = settleWindow(settled, [...overlap, ...after], from, from + ms(8_000));
    expect(result.text).toBe(
      'Please check the proxy before restarting both services and make sure the job ended correctly before noon. Then call Alex.',
    );
  });

  test('review 3: a near match on a short phrase never erases earlier words', () => {
    const settled = {
      words: 'We should stop the old worker after the outstanding tasks finish and the queue drains.'.split(' '),
      cut: cutAt,
    };
    const result = settleWindow(
      settled,
      timed('The old worker now appears healthy and should be left running.', 1_100),
      from,
      from + ms(8_000),
    );
    expect(result.text).toBe(
      'We should stop the old worker after the outstanding tasks finish and the queue drains. The old worker now appears healthy and should be left running.',
    );
  });

  test('earlier rounds: a revised opening, a one-word chance match and an opening cut at the edge all keep every word once', () => {
    const fixtures: [string, string, string][] = [
      [
        'We should move the configuration behind the proxy before restarting both services and checking incoming traffic',
        'Some configurations get placed behind the proxy before restarting both services and checking incoming traffic',
        'tomorrow',
      ],
      [
        'We should restart the service tomorrow and check logs',
        'logs',
        'Ask Alex whether the new build can ship tomorrow',
      ],
      [
        'please fix the login redirect and run the tests again now',
        'ogin redirect and run the tests again now',
        'and push it',
      ],
      ['a b c d e voice mode this', 'voice mode, the', 'code is'],
    ];
    for (const [before, overlap, next] of fixtures) {
      const result = settleWindow(
        { words: before.split(' '), cut: cutAt },
        [...timed(overlap, 0, 900 / overlap.split(' ').length), ...timed(next, 1_100)],
        from,
        from + ms(8_000),
      );
      expect(result.text).toBe(`${before} ${next}`);
    }
  });

  test('settled words never change, and later words settle once they ended long enough ago', () => {
    const window = timed('one two three four five six seven eight nine ten', 1_100, 600);
    const result = settleWindow({ words: ['zero'], cut: cutAt }, window, from, from + ms(8_000));
    expect(result.text).toBe('zero one two three four five six seven eight nine ten');
    // A word settles when it ended 5.8 s before the window's end (8 s): words ending by 2.2 s, so one, two.
    expect(result.settled.words).toEqual(['zero', 'one', 'two']);
    // The cut sits half way between the last settled word and the next one: 1.7 s and 2.3 s into the window.
    expect(result.settled.cut).toBe(from + ms(2_000));
  });

  test('a word whose time moves by a frame between two decodes is neither lost nor said twice', () => {
    // Two words as close as a cut allows (240 ms from the last token of one to the next); the first settles, cut half way at 820 ms.
    const words = (shift: number): HeardWord[] => [
      { text: 'zero', startMs: 300 + shift, lastMs: 700 + shift, endMs: 780 + shift },
      ...timed('one two', 940 + shift),
    ];
    const first = settleWindow({ words: [], cut: from }, words(0), from, from + ms(6_700));
    expect(first.settled).toEqual({ words: ['zero'], cut: from + ms(820) });
    for (const shift of [-80, 0, 80])
      expect(settleWindow(first.settled, words(shift), from, from + ms(6_700)).text).toBe('zero one two');
  });

  test('the cut goes in the widest gap, a pause, not just after the last word ready', () => {
    const words = [
      { text: 'a', startMs: 1_100, lastMs: 1_100, endMs: 1_300 },
      { text: 'b', startMs: 1_900, lastMs: 1_900, endMs: 2_000 },
      { text: 'c', startMs: 2_000, lastMs: 2_000, endMs: 2_100 },
      { text: 'd', startMs: 2_340, lastMs: 2_340, endMs: 2_400 },
    ];
    const result = settleWindow({ words: [], cut: from }, words, from, from + ms(8_000));
    // a, b and c are ready (ended by 2.2 s); the 800 ms pause after a is wider than the 340 ms after c.
    expect(result.settled).toEqual({ words: ['a'], cut: from + ms(1_500) });
    expect(result.text).toBe('a b c d');
  });

  test('no cut is made between two words too close to tell apart', () => {
    const tight = [
      { text: 'a', startMs: 1_100, lastMs: 1_100, endMs: 1_180 },
      { text: 'b', startMs: 1_180, lastMs: 1_180, endMs: 1_260 },
      { text: 'c', startMs: 7_000, lastMs: 7_000, endMs: 7_100 },
    ];
    const result = settleWindow({ words: [], cut: cutAt }, tight, from, from + ms(8_000));
    expect(result.settled.words).toEqual(['a', 'b']);
    expect(result.settled.cut).toBe(from + ms(4_090));
  });
});

describe('the word times a decode reports', () => {
  test("sherpa's tokens become words: a leading space begins one, anything else joins it", () => {
    // From the real native engine on long22.wav.
    expect(
      heardWords({
        tokens: [' the', ' vo', 'ice', ' mod', 'e', ' c', 'ode', ','],
        timestamps: [2.4, 2.72, 2.96, 3.2, 3.44, 3.68, 3.92, 4.32],
        durations: [0.32, 0.24, 0.24, 0.24, 0.24, 0.24, 0.32, 0.24],
      }),
    ).toEqual([
      { text: 'the', startMs: 2400, lastMs: 2400, endMs: 2720 },
      { text: 'voice', startMs: 2720, lastMs: 2960, endMs: 3200 },
      { text: 'mode', startMs: 3200, lastMs: 3440, endMs: 3680 },
      { text: 'code,', startMs: 3680, lastMs: 4320, endMs: 4560 },
    ]);
  });

  test('a result without times gives none', () => {
    expect(heardWords({ text: 'hi' })).toBeUndefined();
    expect(heardWords({ tokens: [' hi'], timestamps: [] })).toBeUndefined();
  });
});

/**
 * A fake engine for a whole turn: the samples carry their own position in the turn, and the speaker says `w0 w1 …`, one word every
 * 400 ms. Like the real one, a decode of a window hears the audio before its first second differently (other words), cuts off a word
 * at either edge, and may report every time a frame early or late.
 */
function speaker(jitter: (decode: number) => number = () => 0) {
  const clock = { now: 0 };
  const decoded: number[] = [];
  const turn = new OfflineTurn({
    runtime: 'native',
    nowMs: () => clock.now,
    abandon: () => undefined,
    transcribe: async samples => {
      const fromMs = ((samples[0] ?? 0) / RATE) * 1000;
      const toMs = fromMs + (samples.length / RATE) * 1000;
      const shift = jitter(decoded.length);
      decoded.push(samples.length / RATE);
      const words: HeardWord[] = [];
      for (let index = 0; index * 400 < toMs; index += 1) {
        const start = index * 400;
        const end = start + 300;
        const at = (text: string, startMs: number, endMs: number) =>
          words.push({
            text,
            startMs: startMs - fromMs + shift,
            lastMs: startMs - fromMs + shift,
            endMs: endMs - fromMs + shift,
          });
        if (end <= fromMs) continue;
        if (start < fromMs) at('ragment', fromMs, end);
        else if (end > toMs) at('frag', start, toMs);
        else if (fromMs > 0 && start < fromMs + 1000) at(`other${index}`, start, end);
        else at(`w${index}`, start, end);
      }
      clock.now += 10;
      return { text: words.map(word => word.text).join(' '), decodeMs: 10, realTimeFactor: 0, words };
    },
  });
  const speak = async (seconds: number): Promise<string[]> => {
    const shown: string[] = [];
    for (let at = 0; at < seconds * RATE; at += UNIT) {
      const words = await turn.push(new Float32Array(UNIT).map((_, index) => at + index));
      if (words !== undefined) shown.push(words);
      await Promise.resolve();
      await Promise.resolve();
    }
    return shown;
  };
  return { speak, decoded };
}

describe('a long turn on native', () => {
  for (const [name, jitter] of [
    ['exact times', () => 0],
    ['times a frame off, alternately early and late', (decode: number) => (decode % 2 === 0 ? 80 : -80)],
  ] as const)
    test(`every interim is the words so far, each once and in order, past 12 s too (${name})`, async () => {
      const { speak, decoded } = speaker(jitter);
      const shown = await speak(30);
      expect(shown.length).toBeGreaterThanOrEqual(20);
      for (const text of shown) {
        const words = text.split(' ');
        const said = words.at(-1) === 'frag' ? words.slice(0, -1) : words;
        expect(said).toEqual(said.map((_, index) => `w${index}`));
      }
      // The last interim reaches the end of what was said (all but the word still being spoken).
      expect(
        shown
          .at(-1)
          ?.split(' ')
          .filter(word => word.startsWith('w')).length,
      ).toBeGreaterThan(70);
      // Past 12 s each decode is about the last 8 s, never the whole turn (the first past 12 s is the last whole one: it settles the first words).
      expect(Math.max(...decoded)).toBeLessThanOrEqual(13.3);
      expect(decoded.filter(length => length > 9).length).toBeLessThanOrEqual(3);
      expect(Math.max(...decoded.slice(-10))).toBeLessThanOrEqual(8.5);
    });

  test('an engine that reports no word times decodes the whole turn instead of cutting a window', async () => {
    const { turn, decoded } = (() => {
      const decoded: number[] = [];
      const turn = new OfflineTurn({
        runtime: 'native',
        nowMs: () => 0,
        abandon: () => undefined,
        transcribe: async samples => {
          decoded.push(samples.length / RATE);
          return { text: `heard ${decoded.length}`, decodeMs: 1, realTimeFactor: 0 };
        },
      });
      return { turn, decoded };
    })();
    for (let at = 0; at < 20 * RATE; at += UNIT) {
      await turn.push(unit);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(decoded.at(-1)).toBeGreaterThan(19);
  });
});
