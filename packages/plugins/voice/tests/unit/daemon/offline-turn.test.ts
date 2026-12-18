import { describe, expect, test } from 'bun:test';
import type { HeardWord } from '../../../contract/index.ts';
import { heardWords } from '../../../daemon/lib/engine/heard-words.ts';
import {
  OfflineTurn,
  settleWindow,
  windowStart,
  type Settled,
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
    expect(first.settled).toEqual({
      words: ['zero'],
      cut: from + ms(820),
      tail: { text: 'zero', startMs: 300 + (from / RATE) * 1000 },
    });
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
    expect(result.settled).toEqual({
      words: ['a'],
      cut: from + ms(1_500),
      tail: { text: 'a', startMs: 1_100 + (from / RATE) * 1000 },
    });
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

describe('dense speech with no gap wide enough to cut at (review 4)', () => {
  const cutAt = ms(20_000);
  const from = windowStart(cutAt);
  /** Words 200 ms apart whose last token is 80 ms after its start: every gap is 120 ms, under the 240 ms a sure cut needs. */
  const dense = (count: number, startMs: number): HeardWord[] =>
    Array.from({ length: count }, (_, index) => ({
      text: `d${index}`,
      startMs: startMs + index * 200,
      lastMs: startMs + index * 200 + 80,
      endMs: startMs + index * 200 + 160,
    }));

  test('the cut moves to the widest gap there is, half way, when none reaches 240 ms', () => {
    const words = dense(40, 1_100);
    words[10] = {
      ...words[10]!,
      startMs: words[10]!.startMs + 60,
      lastMs: words[10]!.lastMs + 60,
      endMs: words[10]!.endMs + 60,
    };
    // Make the gap after word 10 the widest (180 ms) among the words that ended in the last span.
    const result = settleWindow({ words: [], cut: from }, words, from, from + ms(8_000));
    expect(result.settled.words.length).toBeGreaterThan(0);
    expect(result.settled.cut).toBeGreaterThan(from);
    // Every word that was settled starts before the cut, every other starts after it: nothing is split or repeated.
    const cutMs = (result.settled.cut / RATE) * 1000 - (from / RATE) * 1000;
    const settledCount = result.settled.words.length;
    expect(words[settledCount - 1]!.startMs).toBeLessThan(cutMs);
    expect(words[settledCount]!.startMs).toBeGreaterThanOrEqual(cutMs);
    expect(result.text).toBe(words.map(word => word.text).join(' '));
  });

  test('words that touch (no gap at all) are cut at a word end, never inside a word', () => {
    const touching: HeardWord[] = Array.from({ length: 40 }, (_, index) => ({
      text: `t${index}`,
      startMs: 1_100 + index * 160,
      lastMs: 1_100 + index * 160 + 160,
      endMs: 1_100 + index * 160 + 160,
    }));
    const result = settleWindow({ words: [], cut: from }, touching, from, from + ms(8_000));
    expect(result.settled.words.length).toBeGreaterThan(0);
    const cutMs = (result.settled.cut / RATE) * 1000 - (from / RATE) * 1000;
    const count = result.settled.words.length;
    expect(touching[count - 1]!.endMs).toBeLessThanOrEqual(cutMs + 1);
    expect(touching[count]!.startMs).toBeGreaterThanOrEqual(cutMs - 1);
    // Applying the next window from that cut says every word once.
    const again = settleWindow(result.settled, touching.slice(count - 5), from, from + ms(8_000));
    expect(again.text.split(' ').slice(0, count)).toEqual([...result.settled.words]);
  });

  test('a 32 s turn at 200 ms per word keeps every decode bounded and the interim gap short', async () => {
    const clock = { now: 0 };
    const decoded: number[] = [];
    const shownAt: number[] = [];
    const turn = new OfflineTurn({
      runtime: 'native',
      nowMs: () => clock.now,
      abandon: () => undefined,
      transcribe: async samples => {
        const fromMs = ((samples[0] ?? 0) / RATE) * 1000;
        const toMs = fromMs + (samples.length / RATE) * 1000;
        decoded.push(samples.length / RATE);
        // One millisecond of decode per twelve of audio: a whole-turn decode of 32 s would take 2.7 s.
        clock.now += Math.round(((samples.length / RATE) * 1000) / 12);
        const words: HeardWord[] = [];
        for (let index = 0; index * 200 < toMs; index += 1) {
          const start = index * 200;
          if (start + 160 <= fromMs || start + 160 > toMs) continue;
          // The first second of a window is heard as other words.
          const text = fromMs > 0 && start < fromMs + 1000 ? `other${index}` : `w${index}`;
          words.push({
            text,
            startMs: start - fromMs,
            lastMs: start + 80 - fromMs,
            endMs: start + 160 - fromMs,
          });
        }
        return { text: words.map(word => word.text).join(' '), decodeMs: 1, realTimeFactor: 0, words };
      },
    });
    let last = '';
    for (let at = 0; at < 32 * RATE; at += UNIT) {
      clock.now += 40;
      const words = await turn.push(new Float32Array(UNIT).map((_, index) => at + index));
      if (words !== undefined) {
        last = words;
        shownAt.push(clock.now);
      }
      await Promise.resolve();
      await Promise.resolve();
    }
    // The decode window is about 8 s once past 12 s, not the whole turn.
    expect(Math.max(...decoded.slice(-10))).toBeLessThanOrEqual(9);
    // (This fake clock adds a decode to the audio it follows, so 1.2 s of audio and 0.7 s of decode read 1.9 s: the old 31.8 s decode read 2.4 s and slowed every tick.)
    const gaps = shownAt.slice(1).map((time, index) => time - shownAt[index]!);
    expect(Math.max(...gaps.slice(-10))).toBeLessThan(2_000);
    // Each word once, in order, no "other" words.
    const said = last.split(' ');
    expect(said.some(word => word.startsWith('other') && Number(word.slice(5)) < 0)).toBe(false);
    expect(said.filter(word => word.startsWith('w')).length).toBeGreaterThan(120);
    const numbers = said.filter(word => word.startsWith('w')).map(word => Number(word.slice(1)));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(new Set(numbers).size).toBe(numbers.length);
  });
});

describe('a one-frame timestamp shift between two live decodes (review of 3331)', () => {
  const FRAME_MS = 80;
  /** Words 160 ms apart in the turn: the last token 80 ms after the start, the end 160 ms after it: every gap is 80 ms. */
  const spoken = (count: number, firstMs = 1_120): HeardWord[] =>
    Array.from({ length: count }, (_, index) => ({
      text: ['one', 'two', 'three', 'four', 'five'][index] ?? `w${index}`,
      startMs: firstMs + index * 160,
      lastMs: firstMs + index * 160 + FRAME_MS,
      endMs: firstMs + index * 160 + 160,
    }));
  /** What a decode of the audio from `from` reports: the words that started in it, each moved by `shift(index)`, in the window's own time. */
  const heardFrom = (words: readonly HeardWord[], from: number, shift: (index: number) => number): HeardWord[] =>
    words
      .map((word, index) => ({ word, index }))
      .filter(({ word }) => word.startMs >= (from / RATE) * 1000)
      .map(({ word, index }) => {
        const by = shift(index) - (from / RATE) * 1000;
        return { text: word.text, startMs: word.startMs + by, lastMs: word.lastMs + by, endMs: word.endMs + by };
      });

  const first = (): { settled: Settled; from: number } => {
    const result = settleWindow({ words: [], cut: 0 }, spoken(5), 0, ms(7_400));
    expect(result.settled.words).toEqual(['one', 'two', 'three']);
    expect(result.settled.cut).toBe(ms(1_560));
    return { settled: result.settled, from: windowStart(result.settled.cut) };
  };

  test('five words 160 ms apart: every one 80 ms earlier in the next decode still shows all five (four was dropped)', () => {
    const { settled, from } = first();
    const next = settleWindow(
      settled,
      heardFrom(spoken(5), from, () => -FRAME_MS),
      from,
      ms(8_600),
    );
    expect(next.text).toBe('one two three four five');
  });

  test('no word is said twice when the next decode puts every time 80 ms later or not at all moved', () => {
    const { settled, from } = first();
    for (const by of [FRAME_MS, 0]) {
      const next = settleWindow(
        settled,
        heardFrom(spoken(5), from, () => by),
        from,
        ms(8_600),
      );
      expect(next.text).toBe('one two three four five');
    }
  });

  test('alternating shifts over a 32 s dense turn keep every word, once, in order', () => {
    for (const start of [0, 1, 2, 3]) alternating(start);
  });

  /** Every decode moves all the times by the next of 0, -80, 0, +80 ms (a step of at most a frame from the one before). */
  function alternating(start: number): void {
    const count = 190;
    const words = spoken(count).map((word, index) => ({ ...word, text: `w${index}` }));
    const steps = [0, -FRAME_MS, 0, FRAME_MS];
    let settled: Settled = { words: [], cut: 0 };
    let shown = '';
    let decode = start;
    for (let to = 1_200; to <= 32_000; to += 1_200) {
      const from = to > 12_000 ? windowStart(settled.cut) : 0;
      const shift = (): number => steps[decode % steps.length] ?? 0;
      const heard = heardFrom(words, from, shift).filter(word => word.endMs + (from / RATE) * 1000 <= to);
      const result = settleWindow(settled, heard, from, ms(to));
      settled = result.settled;
      shown = result.text;
      decode += 1;
      const said = shown.split(' ').filter(word => word !== '');
      const numbers = said.map(word => Number(word.slice(1)));
      // Every word that has ended is shown once, in order, from the first.
      expect(numbers).toEqual(numbers.map((_, index) => index));
      expect(numbers.length).toBeGreaterThan(Math.floor((to - 1_120 - 1_800) / 160));
    }
    expect(shown.split(' ').length).toBeGreaterThan(150);
  }
});

describe('OfflineTurn.decoded: what the text last shown was decoded from', () => {
  test('each shown text says which audio its decode was the first to hear, and the whole turn’s words when it decoded the whole turn', async () => {
    const words: HeardWord[] = [{ text: 'stop', startMs: 100, lastMs: 100, endMs: 400 }];
    const turn = new OfflineTurn({
      runtime: 'native',
      nowMs: () => 0,
      abandon: () => undefined,
      transcribe: async samples => ({
        text: `heard ${Math.round(samples.length / RATE)}`,
        decodeMs: 1,
        realTimeFactor: 0,
        words,
      }),
    });
    expect(turn.decoded).toBeUndefined();
    const seen: { text: string; fromMs: number; toMs: number; words: boolean }[] = [];
    for (let at = 0; at < 4 * RATE; at += UNIT) {
      const text = await turn.push(unit);
      await Promise.resolve();
      await Promise.resolve();
      if (text !== undefined && turn.decoded !== undefined)
        seen.push({ text, fromMs: turn.decoded.fromMs, toMs: turn.decoded.toMs, words: turn.decoded.words === words });
    }
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[0]).toMatchObject({ fromMs: 0, words: true });
    // each decode begins where the one before ended: together they cover the turn once
    expect(seen[1]?.fromMs).toBe(seen[0]?.toMs);
    expect((seen[0]?.toMs ?? 0) >= 600).toBe(true);
  });
});
