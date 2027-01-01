import { expect, test } from 'bun:test';
import { unshownInWalk } from '../../../contract/code-walk-words.ts';

/**
 * A LINE MADE TO BE SLOW COSTS NO TIME. Each text a page shows is asked for the words of a code walk nobody would see, so its patterns read
 * what strangers and ferrets wrote: settings without end, and spaces without end behind the word (11 seconds with a pattern that tried each split).
 */
test('the words of a code walk are found in no time in a line made to be slow', () => {
  const started = performance.now();
  const settings = `@step a.ts#L1 ${'focus="1" '.repeat(20_000)}!`;
  expect(unshownInWalk('', ['@file a.ts', 'let a = 1;', settings, 'One.'])?.at).toBe(3);
  expect(unshownInWalk(`${' '.repeat(100_000)}!`, ['@file a.ts', 'let a = 1;', '@step a.ts#L1', 'One.'])?.at).toBe(0);
  expect(performance.now() - started).toBeLessThan(1_000);
});
