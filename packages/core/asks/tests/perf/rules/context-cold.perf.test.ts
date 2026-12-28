import { describe, expect, test } from 'bun:test';
import { contextTooPoor } from '../../../daemon/lib/topics/context-cold.ts';

/**
 * THE CONTEXT JUDGE ON LONG TEXT: it runs inside the daemon over every item a ferret raises, so a long context with long runs of spaces and many numbers must
 * be judged at once. References are read in one pass.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/rules/context-cold.perf.test.ts
 */
const itemOf = (context: string) => ({
  type: 'choice' as const,
  title: 'The colour of the gate',
  overview: [{ label: 'You wanted', text: 'A new gate in a calm colour.' }],
  now: `${context}\n\nPick the colour of the gate.`,
  options: [{ label: 'Green' }, { label: 'Grey' }],
  urgency: 0,
});

const seconds = (run: () => void): number => {
  const start = performance.now();
  run();
  return (performance.now() - start) / 1000;
};

describe('a long context never holds the daemon', () => {
  test('600 signs of spaces around 25 numbers are judged in well under a second', () => {
    const numbers = Array.from({ length: 25 }, (_, at) => `F${1000 + at}`).join(`${' '.repeat(500)} (task) `);
    const context = `The garden gate is being painted. ${' '.repeat(500)}${numbers}${' '.repeat(500)} The painter comes on Monday and needs a colour.`;
    let sentence: string | undefined;
    expect(
      seconds(() => {
        sentence = contextTooPoor(itemOf(context));
      }),
    ).toBeLessThan(1);
    expect(sentence).toContain('only by number');
  });

  test('a context of 200,000 signs is judged in well under a second', () => {
    const context = `The garden gate is being painted and the painter comes on Monday. ${'F1234 and a gate. '.repeat(11_000)}`;
    expect(seconds(() => void contextTooPoor(itemOf(context)))).toBeLessThan(1);
  });
});
