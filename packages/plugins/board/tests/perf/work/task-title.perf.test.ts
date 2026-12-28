/** The title of a brief is read in one pass: a very long first line costs its length, not the square of it. */
import { expect, test } from 'bun:test';
import { deriveTaskTitle, headingWords } from '../../../daemon/lib/board/task-title.ts';

test('a heading of 200,000 characters is read at once, by itself and as the title of a brief', () => {
  const space = ' '.repeat(200_000);
  const started = performance.now();
  for (const line of [`# a${space}b`, `#${space}b`, `# a${' #'.repeat(100_000)}b`]) {
    expect(headingWords(line)?.endsWith('b')).toBe(true);
    expect(deriveTaskTitle(line)).not.toBeUndefined();
  }
  expect(performance.now() - started).toBeLessThan(2_000);
});
