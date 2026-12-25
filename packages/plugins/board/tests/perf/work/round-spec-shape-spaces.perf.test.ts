import { describe, expect, test } from 'bun:test';
import { readyForRounds, shapeMakeSpec } from '../../../contract/index.ts';

const spec = (done: string, built: string): string =>
  `# Make spec\n\n## Goal\n\nWords.\n\n## Done when\n\n${done}\n\n## Built check\n\n${built}\n`;

/** One long run of spaces in a check line held the daemon for seconds: the pattern for its proves tail tried every split of them. */
describe('the plan form reads a check line with one long run of spaces in a moment', () => {
  const quickest = (markdown: string): number => {
    const times = [0, 1, 2].map(() => {
      const started = performance.now();
      shapeMakeSpec(markdown);
      readyForRounds(markdown);
      return performance.now() - started;
    });
    return Math.min(...times);
  };

  test('28,000 spaces in a check line that names its goals, ends half-written or goes on, are refused in under 50 ms', () => {
    const spaces = ' '.repeat(28_000);
    for (const line of [
      `- run: bun test${spaces}(proves G1)`,
      `- run: bun test${spaces}(proves G1`,
      `- bun test${spaces}- proves${spaces}G1${spaces}x`,
      `- run: bun test${spaces}`,
      `- run: bun test${spaces}x`,
      `- G1: a${spaces}b`,
    ]) {
      expect(quickest(spec('- G1: a', line))).toBeLessThan(50);
    }
  });
});
