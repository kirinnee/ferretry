import { describe, test } from 'bun:test';
import should from 'should';
import { due, nextRunAt } from '../../../../contract/index.ts';
import { at, spec, T0 } from './support.ts';

describe('nextRunAt and due', () => {
  test('a watch that never ran is due now', () => {
    should(nextRunAt(spec(), undefined, T0)).equal(T0);
    should(due(spec(), undefined, T0)).be.true();
  });

  test('after a run the next one is exactly everySec later, with no jitter', () => {
    const last = at('2026-12-16T17:00:00Z');
    should(nextRunAt(spec(), last, at('2026-12-16T17:00:10Z'))).equal(at('2026-12-16T17:01:00.000Z'));
    should(nextRunAt(spec(), last, at('2026-12-16T19:00:00Z'))).equal(at('2026-12-16T17:01:00.000Z'));
  });

  test('due flips exactly at the boundary', () => {
    const last = at('2026-12-16T17:00:00Z');
    should(due(spec(), last, at('2026-12-16T17:00:59.999Z'))).be.false();
    should(due(spec(), last, at('2026-12-16T17:01:00Z'))).be.true();
  });

  test('the same inputs always give the same answer', () => {
    const results = new Set(Array.from({ length: 20 }, () => nextRunAt(spec(), T0, T0)));
    should(results.size).equal(1);
  });

  test('a clock that moved backwards is not due', () => {
    should(due(spec(), at('2026-12-16T17:10:00Z'), T0)).be.false();
  });

  test('never due or scheduled once the window has ended', () => {
    const w = spec({ window: { until: '2026-12-16T17:05:00Z' } });
    should(due(w, at('2026-12-16T17:03:30Z'), at('2026-12-16T17:04:30Z'))).be.true();
    should(nextRunAt(w, at('2026-12-16T17:04:30Z'), at('2026-12-16T17:04:40Z'))).be.null();
    should(due(w, at('2026-12-16T17:04:30Z'), at('2026-12-16T17:06:00Z'))).be.false();
    should(due(w, undefined, at('2026-12-16T17:05:00Z'))).be.false();
  });
});

describe('an overdue check at the end of the window', () => {
  const w = spec({ window: { until: '2026-12-16T17:03:00Z' } });
  const last = at('2026-12-16T17:00:00Z');
  test('at the deadline an overdue tick is not scheduled and not due', () => {
    should(nextRunAt(w, last, at('2026-12-16T17:03:00Z'))).be.null();
    should(due(w, last, at('2026-12-16T17:03:00Z'))).be.false();
  });
  test('after the deadline it is not due either', () => {
    should(due(w, last, at('2026-12-16T17:09:00Z'))).be.false();
    should(due(w, undefined, at('2026-12-16T17:09:00Z'))).be.false();
  });
  test('one tick before the deadline an overdue check is still due', () => {
    should(due(w, last, at('2026-12-16T17:02:59Z'))).be.true();
  });
});
