import { expect, test } from 'bun:test';
import { installManualClock } from '../../../src/testing/manual-clock.ts';

test('a timer cleared late, by something an earlier test left behind, never takes down a timer of the next clock', () => {
  const earlier = installManualClock();
  const old = setTimeout(() => undefined, 8_000);
  earlier.restore();
  const clock = installManualClock();
  try {
    let ran = 0;
    setTimeout(() => (ran += 1), 1_000);
    clearTimeout(old);
    clock.advance(1_000);
    expect(ran).toBe(1);
  } finally {
    clock.restore();
  }
});
