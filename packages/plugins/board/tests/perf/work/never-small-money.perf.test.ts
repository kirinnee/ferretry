import { describe, expect, it } from 'bun:test';
import { speaksOfMoney } from '../../../daemon/lib/work/never-small.ts';

/**
 * THE MONEY LOOK'S BOUND. `speaksOfMoney` reads every line of a plan while it is written, in the one daemon process, so no line may hold
 * the event loop: a pattern that runs away on a long line takes seconds. Each shape is what one of its patterns begins with, 64 KB of it
 * on one line; they take about a millisecond each.
 */
const BUDGET_MS = 200;
const SIZE = 65_536;

describe('the money look stays inside the event-loop budget', () => {
  it.each(['1', '1.', '1 ', ' ', '`', '` a', 'cost ', 'costs about ', '$ ', 'pric ', 'cancel ', 'in charg ', 'a'])(
    'should read 64 KB of %j on one line in under 200 ms',
    shape => {
      const line = shape.repeat(SIZE / shape.length);
      const started = performance.now();
      const answer = speaksOfMoney(line);
      const took = performance.now() - started;
      console.log(`GATE ${JSON.stringify(shape)}: ${took.toFixed(1)} ms (limit ${String(BUDGET_MS)})`);
      expect(answer).toBe(false);
      expect(took).toBeLessThan(BUDGET_MS);
    },
  );
});
