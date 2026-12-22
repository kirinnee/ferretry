import { describe, expect, test } from 'bun:test';
import { readTree } from '../../agent/drivers/android/tree.ts';

/** PERFORMANCE: the phone's own text tree is read in linear time. A 100 KB label took 10.9 s with the old quadratic reader. */
const dump = (nodes: string): string => `<?xml version='1.0'?><hierarchy rotation="0">${nodes}</hierarchy>`;

describe('the Android text tree reader on hostile dumps', () => {
  test('1 MB of unclosed nodes, one 1 MB label, a million quotes and 300k attributes are each read in well under a second', () => {
    const cases = [
      dump('<node text="x" '.repeat(65_000)),
      dump(`<node text="${'a'.repeat(1_000_000)}" clickable="true" bounds="[0,0][1,1]"/>`),
      dump(`<node text='${'"'.repeat(1_000_000)}' clickable="true"/>`),
      dump(`<node ${"a='".repeat(300_000)}`),
      dump('<node'.repeat(200_000)),
    ];
    for (const hostile of cases) {
      const started = performance.now();
      readTree(hostile);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });
});
