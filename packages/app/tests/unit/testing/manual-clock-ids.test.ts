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

test('time moved by 500 reads as 500, also when the real clock stood between two milliseconds', () => {
  const real = Object.getOwnPropertyDescriptor(performance, 'now');
  // A start at which 1,000 later minus 500 later is 499.999…
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => 1187.9709012231044 });
  const clock = installManualClock();
  try {
    clock.advance(500);
    const from = performance.now(); // not-a-budget: the clock moved by hand, not a speed limit
    clock.advance(500);
    expect(performance.now() - from).toBe(500); // not-a-budget: the clock moved by hand, not a speed limit
  } finally {
    clock.restore();
    if (real === undefined) Reflect.deleteProperty(performance, 'now');
    else Object.defineProperty(performance, 'now', real);
  }
});
