import { describe, expect, test } from 'bun:test';
import type { HeardWord } from '../../../contract/index.ts';
import type { ScoredWindow } from '../../../daemon/lib/speaker/reading.ts';
import { heldByCaller, stopCount, stopSpansOf, tiedToCaller } from '../../../daemon/lib/speaker/stop-spans.ts';

/** WHERE A STOP WORD WAS SAID, AND WHETHER THE CALLER WAS SPEAKING THERE (`stop-spans.ts`): pure. */

const word = (text: string, startMs: number, endMs = startMs + 300): HeardWord => ({
  text,
  startMs,
  lastMs: startMs,
  endMs,
});
const window = (startMs: number, endMs: number, label: ScoredWindow['label']): ScoredWindow => ({
  startMs,
  endMs,
  score: label === 'me' ? 0.9 : 0.1,
  label,
});

describe('stopCount', () => {
  test.each([
    ['the game is on', 0],
    ['Stop.', 1],
    ['no way, wait for it', 2],
    ['hold on a second', 1],
    ['shut up and stop', 2],
    ['hold it on', 0], // a phrase is two words that follow each other
    ['the no one', 1], // a stop word beside a word is not a phrase of its own
  ] as const)('"%s" holds %d', (text, count) => expect(stopCount(text)).toBe(count));
});

describe('stopSpansOf: the engine’s own times', () => {
  test('a stop word is its own span; a phrase runs from its first word to its last', () => {
    const spans = stopSpansOf([word('the', 0), word('Stop.', 1_000), word('hold', 2_000), word('on', 2_400, 2_700)]);
    expect(spans).toEqual([
      { startMs: 1_000, endMs: 1_300 },
      { startMs: 2_000, endMs: 2_700 },
    ]);
  });

  test('no stop word, no span', () => expect(stopSpansOf([word('the', 0), word('game', 400)])).toEqual([]));
});

describe('tiedToCaller: a window of the caller must overlap the stop word', () => {
  const stop = [{ startMs: 2_000, endMs: 2_400 }];
  test('a me window over the word ties it', () => expect(tiedToCaller([window(1_500, 3_000, 'me')], stop)).toBe(true));
  test('a me window clear of the word (her "yeah" elsewhere) ties nothing', () =>
    expect(tiedToCaller([window(0, 1_500, 'me'), window(2_600, 4_000, 'me')], stop)).toBe(false));
  test('an other or unsure window over the word ties nothing', () => {
    expect(tiedToCaller([window(1_500, 3_000, 'other')], stop)).toBe(false);
    expect(tiedToCaller([window(1_500, 3_000, 'unsure')], stop)).toBe(false);
  });
  test('a brush with the edge of the word is not enough (under 200 ms of it)', () => {
    expect(tiedToCaller([window(0, 2_100, 'me')], stop)).toBe(false);
    expect(tiedToCaller([window(0, 2_250, 'me')], stop)).toBe(true);
  });
  test('a stop span shorter than the bar needs all of itself covered', () =>
    expect(tiedToCaller([window(0, 2_150, 'me')], [{ startMs: 2_000, endMs: 2_100 }])).toBe(true));
  test('no stop word, nothing to tie', () => expect(tiedToCaller([window(0, 3_000, 'me')], [])).toBe(false));
});

describe('heldByCaller: the stricter proof that stops the WORK', () => {
  const stop = { startMs: 2_000, endMs: 2_400 };
  test('a window of hers that holds the whole word', () =>
    expect(heldByCaller([window(1_500, 3_000, 'me')], [stop])).toBe(true));
  test('within a frame or two of its edge still holds it', () =>
    expect(heldByCaller([window(2_030, 3_500, 'me')], [stop])).toBe(true));
  test('a window that only brushes the word (enough to tie, not to hold) is not enough', () => {
    const windows = [window(750, 2_250, 'me')];
    expect(tiedToCaller(windows, [{ startMs: 2_050, endMs: 2_350 }])).toBe(true);
    expect(heldByCaller(windows, [{ startMs: 2_050, endMs: 2_350 }])).toBe(false);
  });
  test('another voice’s or an unsure window never holds it', () => {
    expect(heldByCaller([window(1_500, 3_000, 'other')], [stop])).toBe(false);
    expect(heldByCaller([window(1_500, 3_000, 'unsure')], [stop])).toBe(false);
  });
  test('no stop words (no word times): nothing is held', () =>
    expect(heldByCaller([window(1_500, 3_000, 'me')], [])).toBe(false));
});
