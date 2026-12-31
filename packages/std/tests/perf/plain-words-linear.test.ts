import { expect, test } from 'bun:test';
import { plainWords } from '../../src/plain-words.ts';

test('a hostile title is read in time that grows with its length alone', () => {
  const slow = (n: number): number => {
    const text = `${'*a '.repeat(n)}${'[x]('.repeat(n)}${'`'.repeat(n)}`;
    const from = Bun.nanoseconds();
    plainWords(text);
    return Bun.nanoseconds() - from;
  };
  slow(1_000);
  expect(slow(20_000)).toBeLessThan(2_000_000_000);
});
