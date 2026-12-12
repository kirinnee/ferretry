import { describe, expect, test } from 'bun:test';
import { soundSpan, wordStartsMs, wordsOf } from '../../../daemon/lib/stream/word-timings.ts';

/** 16 kHz: one second is 16,000 samples. */
const loud = (ms: number): Int16Array => new Int16Array(ms * 16).fill(10_000);
const quiet = (ms: number): Int16Array => new Int16Array(ms * 16);
const join = (...parts: Int16Array[]): Int16Array => {
  const out = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

describe('word timings', () => {
  test('three words over 900 ms of sound start by their letters (a letter, plus one for the gap)', () => {
    // weights: 4, 4, 6 of 14 → 0, 900*4/14, 900*8/14
    expect(wordStartsMs('Fix the build', loud(900), 0)).toEqual([0, 257, 514]);
  });

  test('the first and last sound anchor the span: lead-in and tail silence are not spread over the words', () => {
    const piece = join(quiet(200), loud(900), quiet(300));
    const span = soundSpan(piece);
    expect(span.from).toBe(200 * 16);
    expect(span.to).toBe(1_100 * 16);
    expect(wordStartsMs('Fix the build', piece, 0)).toEqual([200, 457, 714]);
  });

  test('a piece later in a line starts after the sound before it', () => {
    expect(wordStartsMs('Fix the build', loud(900), 16_000)).toEqual([1_000, 1_257, 1_514]);
  });

  test('a silent piece is spread over its whole length, and no words is no starts', () => {
    expect(wordStartsMs('a b', quiet(400), 0)).toEqual([0, 200]);
    expect(wordStartsMs('   ', loud(100), 0)).toEqual([]);
    expect(wordsOf(' one  two ')).toEqual(['one', 'two']);
  });

  test('starts never go backwards', () => {
    const starts = wordStartsMs('Okay, I will run the whole test suite now.', loud(2_500), 3_200);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  });
});
