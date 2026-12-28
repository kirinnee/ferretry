/** Headings are read in one pass: a very long line costs its length, not the square of it. The rule itself is in `tests/unit/work/`. */
import { expect, test } from 'bun:test';
import { headingLine, specFirstSectionWords } from '../../../contract/index.ts';

test('a line of 200,000 characters is read at once, by itself and in the scan of a whole spec', () => {
  const space = ' '.repeat(200_000);
  const started = performance.now();
  for (const line of [`## a${space}b`, `## a${space}#x`, `##${space}x`, `## a${' #'.repeat(100_000)}x`]) {
    expect(headingLine(line)?.level).toBe(2);
    expect(specFirstSectionWords(`${line}\nwords\n`)).toContain('words');
  }
  // With the square of the line each of them took many seconds.
  expect(performance.now() - started).toBeLessThan(2_000);
});
