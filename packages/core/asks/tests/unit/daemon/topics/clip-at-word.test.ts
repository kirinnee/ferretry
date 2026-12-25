import { describe, expect, test } from 'bun:test';
import { clipAtWord } from '../../../../daemon/lib/topics/clip-at-word.ts';

const TAIL = '… The rest is in the tab What came out.';

describe('a long result cut for its line', () => {
  test('should end at a word and say where the rest is', () => {
    const words = `Finished: ${'The change is in and the checks all passed. '.repeat(20)}`;
    const cut = clipAtWord(words, 320, TAIL);
    expect(cut.length).toBeLessThanOrEqual(320);
    expect(cut.endsWith(TAIL)).toBe(true);
    const body = cut.slice(0, -TAIL.length);
    expect(words.startsWith(body)).toBe(true);
    // The next character of the original is a space: the cut is between words.
    expect(words.charAt(body.length)).toBe(' ');
  });
  test('should cut where it stands when one word is longer than the room', () => {
    const cut = clipAtWord('x'.repeat(500), 320, TAIL);
    expect(cut.length).toBe(320);
    expect(cut.endsWith(TAIL)).toBe(true);
  });
  test('should not split a surrogate pair', () => {
    const cut = clipAtWord('😀'.repeat(300), 100, TAIL);
    expect(cut.isWellFormed()).toBe(true);
  });
});
