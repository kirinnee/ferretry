import { describe, expect, test } from 'bun:test';
import { ownerSaidIt } from '../../../daemon/lib/rules/source.ts';

/**
 * THE SOURCE CHECK ON ADVERSARIAL TEXT: it runs inside the daemon over every message the owner sent a ferret, so a pasted log or one very long
 * word must never hold the daemon (a 4,000 line paste once took 5 s: the time went with the square of the lines).
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/rules/source.perf.test.ts
 */
const RULE = 'never merge without asking me';

const seconds = (run: () => void): number => {
  const start = performance.now();
  run();
  return (performance.now() - start) / 1000;
};

describe('a pasted log or a very long word never holds the daemon', () => {
  test('8,000 lines of plain text with no full stop are read in well under a second', () => {
    const log = Array.from({ length: 8000 }, (_, at) => `line ${at} of a pasted log`).join('\n');
    expect(seconds(() => ownerSaidIt(RULE, [log]))).toBeLessThan(1);
  });

  test('one word of 200,000 letters is read in well under a second', () => {
    const text = `See ${'x'.repeat(200_000)} please. Never merge without asking me.`;
    expect(seconds(() => ownerSaidIt(RULE, [text]))).toBeLessThan(1);
  });

  test('a run of 100,000 marks and a line of 100,000 dots are read in well under a second', () => {
    const marks = `a${'!'.repeat(100_000)}b ${'.'.repeat(100_000)}x\nNever merge without asking me.`;
    expect(seconds(() => ownerSaidIt(RULE, [marks]))).toBeLessThan(1);
  });

  test('a run of 24,500 colon labels and 4,000 "a: a:" labels is read in well under a second', () => {
    expect(seconds(() => ownerSaidIt(RULE, [`${'a:'.repeat(24_500)} Never merge without asking me.`]))).toBeLessThan(1);
    expect(seconds(() => ownerSaidIt(RULE, [`${'a: '.repeat(4_000)}never merge without asking me`]))).toBeLessThan(1);
  });

  test('500 ordinary messages together are read in well under a second', () => {
    const messages = Array.from(
      { length: 500 },
      (_, at) => `Hello ${at}.\nPlease use metric units, thanks.\nRules:\n- be brief\n- be kind`,
    );
    expect(seconds(() => ownerSaidIt(RULE, messages))).toBeLessThan(1);
  });
});
