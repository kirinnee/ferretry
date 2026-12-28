/**
 * A LONG RUN OF BLANKS IS READ ONCE, in the perf tier because the claim is a wall-clock one: marked words are cleaned at every change of the marks, and
 * asked from each blank anew a run takes the square of its length (32,000 blanks: a second instead of a millisecond). What the cleaning keeps
 * and takes is in `tests/unit/compose/quote.test.ts`.
 */
import { expect, test } from 'bun:test';
import { cleanQuotedText } from '../../../src/compose/quote.ts';

test('a line of 32,000 blanks and a letter is cleaned in about a millisecond, never in the square of its length', () => {
  const line = `${' '.repeat(32_000)}x`;
  const start = performance.now();
  const clean = cleanQuotedText(line);
  expect(performance.now() - start).toBeLessThan(250);
  expect(clean).toBe(line);
});
