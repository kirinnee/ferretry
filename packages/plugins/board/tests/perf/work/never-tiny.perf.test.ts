import { describe, expect, it } from 'bun:test';
import { neverTinyIn } from '../../../daemon/lib/work/never-small.ts';

/**
 * THE WISH LOOK'S BOUND. `neverTinyIn` reads the owner's whole ask at every triage, in the one daemon process, so no wish may hold the event
 * loop: a pattern that runs away takes seconds. Each shape is what a pattern, a quote or a line end begins with, 64 KB of it; they take about
 * 40 milliseconds each.
 */
const BUDGET_MS = 1_000;
const SIZE = 65_536;

describe('the wish look stays inside the event-loop budget', () => {
  it.each([
    ...['\n', '\n- A', '"a" ', '"a', '“a ', '„a ', '`a ', ' ', 'a-'],
    ...['sign ', 'log ', 'pay ', 'set a a a ', 'cancel a a a ', 'remove a a a ', 'put '],
  ])('should read 64 KB of %j in under 1000 ms', shape => {
    const wish = shape.repeat(SIZE / shape.length);
    const started = performance.now();
    const answer = neverTinyIn(wish);
    const took = performance.now() - started;
    console.log(`GATE ${JSON.stringify(shape)}: ${took.toFixed(1)} ms (limit ${String(BUDGET_MS)})`);
    expect(answer?.what).toBe(shape === 'pay ' ? 'money' : undefined);
    expect(took).toBeLessThan(BUDGET_MS);
  });
});
