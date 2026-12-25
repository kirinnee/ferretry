import { describe, expect, test } from 'bun:test';
import { hasWrittenInvisible, INVISIBLE_SENTENCE } from '../../../contract/index.ts';

describe('an invisible character Claude writes out as its letters', () => {
  test('four to six hex digits between <U+ and >, either case', () => {
    for (const text of ['<U+200B>', 'a <u+200b> b', '<U+1F600>', '<U+10FFFF>', 'echo ZW<U+200B>SP'])
      expect(hasWrittenInvisible(text)).toBe(true);
  });

  test('anything else is just text', () => {
    for (const text of ['', 'echo hi', '<U+20>', '<U+1234567>', '<U+XYZW>', 'U+200B', '<200B>'])
      expect(hasWrittenInvisible(text)).toBe(false);
  });

  test('the sentence says what happened', () => {
    expect(INVISIBLE_SENTENCE).toBe('It has an invisible character in it.');
  });
});
