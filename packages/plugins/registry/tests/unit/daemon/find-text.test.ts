import { describe, expect, test } from 'bun:test';
import { cleanLine, fold } from '../../../daemon/lib/find/text.ts';

describe('outside text', () => {
  test('becomes one plain line with nothing hidden in it', () => {
    expect(cleanLine('  pdf\u202Egpj\u200B tool\n\tfor\u0007 you  ', 80)).toBe('pdfgpj tool for you');
  });

  test('is cut to its bound, never through a surrogate pair', () => {
    expect(cleanLine('abcdef', 3)).toBe('abc');
    expect(cleanLine('ab\u{1F600}', 3)).toBe('ab');
    expect(cleanLine('ab cd', 3)).toBe('ab');
    expect(cleanLine('x\uD800y', 8)).toBe('x\uFFFDy');
  });

  test('is nothing when nothing readable is left', () => {
    expect(cleanLine('\u200B \n', 10)).toBeUndefined();
    expect(cleanLine(7, 10)).toBeUndefined();
  });

  test('is compared in one spelling and no case', () => {
    expect(fold('ＰＤＦ Forms')).toBe('pdf forms');
  });
});
