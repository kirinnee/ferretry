import { describe, expect, test } from 'bun:test';
import { diffFolders } from '../../daemon/lib/diff.ts';
import { files } from '../unit/support.ts';

/**
 * The speed half of the diff (the correctness half, and the shared cell budget, are `tests/unit/diff.test.ts`): the diff runs on
 * the daemon's main loop, so a folder at the review's line cap must be read in the time of a blink, not seconds.
 */
const block = (tag: string, n: number, width: number): string =>
  `${Array.from({ length: n }, (_, index) => `${tag}${String(index)}`.padEnd(width, '.')).join('\n')}\n`;

describe('the diff is bounded for the whole folder (it runs on the daemon main loop)', () => {
  test('a folder at its line cap, with every file rewritten, is diffed in well under the time that stalls a daemon', () => {
    // 50 000 lines a side, the most the review lets through: eight files of 2 000 lines that each used to fill a 4 M-cell table
    // (twice: once for the diff, once for the stat), and one 34 000-line file. Seconds before, a few tens of milliseconds now.
    const before: Record<string, string> = { big: block('a-', 34_000, 52) };
    const after: Record<string, string> = { big: block('b-', 34_000, 52) };
    for (let index = 0; index < 8; index += 1) {
      before[`f${String(index)}.ts`] = block(`a${String(index)}-`, 2000, 52);
      after[`f${String(index)}.ts`] = block(`b${String(index)}-`, 2000, 52);
    }
    const started = performance.now();
    const { stat, text } = diffFolders(files(before), files(after));
    const elapsed = performance.now() - started;
    expect(stat).toHaveLength(9);
    expect(text.length).toBeGreaterThan(5_000_000);
    expect(elapsed).toBeLessThan(250);
  });
});
