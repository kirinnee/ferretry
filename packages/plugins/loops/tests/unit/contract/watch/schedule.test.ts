import { describe, test } from 'bun:test';
import should from 'should';
import {
  due,
  dueTick,
  emptyStats,
  nextRunAt,
  recordCheck,
  tickAt,
  tickCount,
  windowState,
} from '../../../../contract/index.ts';
import { at, seen, spec, T0 } from './support.ts';

const start = { startedAt: T0 };
const afterTick = (lastTickAt: ReturnType<typeof at>) => ({ startedAt: T0, lastTickAt });

describe('the tick grid', () => {
  test('the first tick is the start, and the next ones are exactly everySec apart, with no jitter', () => {
    should(nextRunAt(spec(), start, T0)).equal(T0);
    should(due(spec(), start, T0)).be.true();
    should(nextRunAt(spec(), afterTick(T0), at('2026-12-16T17:00:10Z'))).equal(at('2026-12-16T17:01:00.000Z'));
    should(tickAt(spec(), T0, 3)).equal(at('2026-12-16T17:03:00.000Z'));
  });

  test('due flips exactly at the boundary', () => {
    should(due(spec(), afterTick(T0), at('2026-12-16T17:00:59.999Z'))).be.false();
    should(due(spec(), afterTick(T0), at('2026-12-16T17:01:00Z'))).be.true();
  });

  test('the same inputs always give the same answer', () => {
    should(new Set(Array.from({ length: 20 }, () => nextRunAt(spec(), start, T0))).size).equal(1);
  });

  test('a clock that moved backwards is not due', () => {
    should(due(spec(), { startedAt: at('2026-12-16T17:10:00Z') }, T0)).be.false();
    should(due(spec(), afterTick(at('2026-12-16T17:10:00Z')), T0)).be.false();
  });

  test('cadence is measured from the scheduled start, never from when the probe finished', () => {
    // The 17:00 tick finished at 17:00:20 (a 20 s probe). The next tick is still 17:00:30, not 17:00:50.
    const w = spec({ everySec: 30 });
    const stats = recordCheck(emptyStats(T0), seen({ at: '2026-12-16T17:00:20Z' }), 'quiet', T0);
    should(nextRunAt(w, { startedAt: T0, lastTickAt: stats.lastTickAt }, at('2026-12-16T17:00:25Z'))).equal(
      at('2026-12-16T17:00:30.000Z'),
    );
    should(due(w, { startedAt: T0, lastTickAt: stats.lastTickAt }, at('2026-12-16T17:00:30Z'))).be.true();
  });

  test('after an outage only the latest overdue tick is run, so missed ticks are missed, not fired in a burst', () => {
    const late = at('2026-12-16T17:10:30Z');
    should(dueTick(spec(), afterTick(T0), late)).equal(at('2026-12-16T17:10:00.000Z'));
    should(dueTick(spec(), afterTick(at('2026-12-16T17:10:00Z')), late)).be.null();
  });
});

describe('the window end is exclusive and shared', () => {
  const w = spec({ window: { until: '2026-12-16T17:03:00Z' } });
  test('a tick AT the deadline is not scheduled and not due', () => {
    should(tickCount(w, T0)).equal(3);
    should(nextRunAt(w, afterTick(at('2026-12-16T17:02:00Z')), at('2026-12-16T17:02:30Z'))).be.null();
    should(due(w, afterTick(at('2026-12-16T17:01:00Z')), at('2026-12-16T17:03:00Z'))).be.false();
  });
  test('after the deadline nothing is due, overdue or not', () => {
    should(due(w, afterTick(T0), at('2026-12-16T17:09:00Z'))).be.false();
    should(due(w, start, at('2026-12-16T17:09:00Z'))).be.false();
  });
  test('one tick before the deadline an overdue check is still due', () => {
    should(due(w, afterTick(T0), at('2026-12-16T17:02:59Z'))).be.true();
  });
  test('tickCount: the start counts, the end does not, forever has none to count', () => {
    should(tickCount(spec({ window: { until: '2026-12-16T17:02:59Z' } }), T0)).equal(3);
    should(tickCount(spec({ window: { until: '2026-12-16T17:03:01Z' } }), T0)).equal(4);
    should(tickCount(spec({ window: { until: '2026-12-16T17:00:00Z' } }), T0)).equal(0);
    should(tickCount(spec(), T0)).be.undefined();
  });
});

describe('proof and timer count the same ticks', () => {
  const run = (watch: ReturnType<typeof spec>, probeSec: number) => {
    // Plays the timer: every tick it hands out is run, takes probeSec, and is recorded as a quiet check.
    let stats = emptyStats(T0);
    let now = T0;
    for (let guard = 0; guard < 10_000; guard += 1) {
      const tick = dueTick(watch, { startedAt: T0, lastTickAt: stats.lastTickAt }, now);
      if (tick === null) {
        const next = nextRunAt(watch, { startedAt: T0, lastTickAt: stats.lastTickAt }, now);
        if (next === null) break;
        now = next;
        continue;
      }
      const finished = at(new Date(Date.parse(tick) + probeSec * 1000).toISOString());
      stats = recordCheck(stats, seen({ at: finished }), 'quiet', tick);
      now = finished;
    }
    return stats;
  };

  test('a 179 s window at 60 s holds three ticks: two quiet checks are not 80 percent', () => {
    const w = spec({ everySec: 60, window: { until: '2026-12-16T17:02:59Z' } });
    should(tickCount(w, T0)).equal(3);
    const two = recordCheck(
      recordCheck(emptyStats(T0), seen(), 'quiet', T0),
      seen(),
      'quiet',
      at('2026-12-16T17:01:00Z'),
    );
    should(windowState(w, at('2026-12-16T17:02:59Z'), two).canProve).be.false();
    should(windowState(w, at('2026-12-16T17:02:59Z'), run(w, 5)).canProve).be.true();
  });

  test('a 20 s probe on a 30 s cadence over 10 minutes: the timer runs every tick and the proof counts them all', () => {
    const w = spec({
      everySec: 30,
      window: { until: '2026-12-16T17:10:00Z' },
      probe: { kind: 'command', target: 'x', timeoutSec: 25 },
    });
    const stats = run(w, 20);
    should(stats.checks).equal(20);
    should(tickCount(w, T0)).equal(20);
    should(windowState(w, at('2026-12-16T17:10:00Z'), stats)).eql({ state: 'passed-quiet', canProve: true });
  });
});
