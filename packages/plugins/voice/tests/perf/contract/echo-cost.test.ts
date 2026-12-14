import { describe, expect, test } from 'bun:test';
import { ECHO_WORDS_KEPT, splitEcho, wordsOf } from '../../../contract/index.ts';

/**
 * THE COST OF THE ECHO SPLIT (review 3397 r1): the page asks it on every revision of a turn's words, so even the largest turn
 * against the largest reply window stays a small slice. Each call keeps its own scores, so a pair of words is compared once
 * however many runs are looked for. Measured on a desktop host: about 10 ms for the worst case below. The correctness of these
 * shapes is `tests/unit/contract/echo.test.ts`.
 */
const REPLY = wordsOf(
  'Sea otters are one of the smallest marine mammals. They are the only mammals without a layer of blubber, so they depend on dense fur to keep warm. They live all along the Pacific coast of North America, and they eat sea urchins.',
);
const WINDOW = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) => REPLY[(at * 7) % REPLY.length] ?? '');
const STRANGER = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) => `person${at}q`);
/** Five stretches of the reply, each followed by words of the person's: many runs to find. */
const FIVE_RUNS = Array.from({ length: 5 }, (_, at) => [
  ...WINDOW.slice(at * 20, at * 20 + 15),
  'stop',
  'there',
  'please',
])
  .flat()
  .slice(0, 99);

/** The median of 16 warm calls, in ms. */
const median = (heard: readonly string[], reply: readonly string[]): number => {
  splitEcho(heard.join(' '), reply);
  const took: number[] = [];
  for (let each = 0; each < 16; each += 1) {
    const started = performance.now();
    splitEcho(heard.join(' '), reply);
    took.push(performance.now() - started);
  }
  return took.sort((a, b) => a - b)[8] ?? Number.POSITIVE_INFINITY;
};

describe('the echo split stays a small slice at the largest window', () => {
  test.each([
    ['a whole window heard back', WINDOW, WINDOW],
    ['a whole window of the person’s own', STRANGER, WINDOW],
    ['five stretches of echo among the person’s words', FIVE_RUNS, WINDOW],
  ])('%s: under 40 ms', (_name, heard, reply) => {
    expect(median(heard, reply)).toBeLessThan(40);
  });
});
