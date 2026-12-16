import { describe, test } from 'bun:test';
import should from 'should';
import {
  dueTick,
  emptyStats,
  expectedChecks,
  recordCheck,
  stopWatch,
  windowState,
} from '../../../../contract/index.ts';
import { at, seen, spec, T0 } from './support.ts';

const windowed = spec({ window: { until: '2026-12-16T18:00:00Z' } });
const before = at('2026-12-16T17:30:00Z');
const after = at('2026-12-16T18:00:00Z');
/** n quiet checks a minute apart from 17:00: a 17:00-18:00 window at a 60 s cadence holds 60 ticks (the end is exclusive). */
const quietChecks = (n: number) => {
  let stats = emptyStats(at('2026-12-16T17:00:00Z'));
  for (let i = 0; i < n; i++) {
    stats = recordCheck(stats, seen({ at: new Date(Date.UTC(2026, 11, 16, 17, i)).toISOString() }), 'quiet');
  }
  return stats;
};
const quietStats = recordCheck(emptyStats(T0), seen(), 'quiet');

describe('windowState', () => {
  test('running until the window passes', () => {
    should(windowState(windowed, before, quietStats)).eql({ state: 'running', canProve: false });
  });

  test('a window that passed with only quiet checks that cover it may mark the make card proven', () => {
    should(windowState(windowed, after, quietChecks(60))).eql({ state: 'passed-quiet', canProve: true });
    should(windowState(windowed, after, quietChecks(48)).canProve).be.true();
    should(windowState(windowed, after, quietChecks(47)).canProve).be.false();
  });

  test('one quiet check in a long window is not coverage', () => {
    should(windowState(windowed, after, quietStats)).eql({ state: 'passed-quiet', canProve: false });
  });

  test('a short window needs at least 80 percent of its expected checks', () => {
    const three = spec({ window: { until: '2026-12-16T17:03:00Z' } });
    const pass = at('2026-12-16T17:03:00Z');
    const checks = (n: number) => {
      let stats = emptyStats(at('2026-12-16T17:00:00Z'));
      for (let i = 0; i < n; i++) {
        stats = recordCheck(stats, seen({ at: new Date(Date.UTC(2026, 11, 16, 17, i)).toISOString() }), 'quiet');
      }
      return stats;
    };
    should(windowState(three, pass, checks(1)).canProve).be.false();
    should(windowState(three, pass, checks(2)).canProve).be.false();
    should(windowState(three, pass, checks(3)).canProve).be.true();
  });

  test('the start the daemon passes counts: a watch that began long before its first check is not covered', () => {
    const late = recordCheck(emptyStats(at('2026-12-16T17:00:00Z')), seen({ at: '2026-12-16T17:59:00Z' }), 'quiet');
    should(windowState(windowed, after, late).canProve).be.false();
  });

  test('a daemon down until 17:02:30 in a 17:00-17:03 window: one late check at the start the timer used is not proof', () => {
    const three = spec({ window: { until: '2026-12-16T17:03:00Z' } });
    const down = emptyStats(T0);
    // The timer, reading the SAME stats the proof reads, hands out only the latest overdue tick: 17:02.
    const tick = dueTick(three, down, at('2026-12-16T17:02:30Z'));
    should(tick).equal(at('2026-12-16T17:02:00.000Z'));
    const stats = recordCheck(down, seen({ at: '2026-12-16T17:02:31Z' }), 'quiet', tick!);
    should(stats.startedAt).equal(T0);
    should(expectedChecks(three, stats)).equal(3);
    should(windowState(three, at('2026-12-16T17:04:00Z'), stats)).eql({ state: 'passed-quiet', canProve: false });
  });

  test('a check never moves the start: the first tick run late does not become the start', () => {
    const stats = recordCheck(
      emptyStats(T0),
      seen({ at: '2026-12-16T18:30:00Z' }),
      'quiet',
      at('2026-12-16T18:30:00Z'),
    );
    should(stats.startedAt).equal(T0);
  });

  test('the start is required: stats cannot be made without it (typecheck enforces this line)', () => {
    // @ts-expect-error emptyStats needs the start; with no start a first late check could stand in for it
    should(emptyStats().startedAt).be.undefined();
  });

  test('a window that passed with a wake is not proof', () => {
    const woke = recordCheck(quietStats, seen({ value: 900 }), 'wake');
    should(windowState(windowed, after, woke)).eql({ state: 'passed-with-wakes', canProve: false });
  });

  test('a broken probe is a wake, so a window it broke proves nothing', () => {
    const broke = recordCheck(quietStats, seen({ status: 'error' }), 'wake');
    should(windowState(windowed, after, broke).canProve).be.false();
  });

  test('a window nobody looked through proves nothing', () => {
    should(windowState(windowed, after, emptyStats(T0))).eql({ state: 'passed-quiet', canProve: false });
  });

  test('forever never passes', () => {
    should(windowState(spec(), at('2099-01-01T00:00:00Z'), quietStats)).eql({ state: 'running', canProve: false });
  });

  test('stopped early is stopped, never proof; a stop after the window is only tidying', () => {
    const early = stopWatch(quietStats, at('2026-12-16T17:40:00Z'));
    should(windowState(windowed, after, early)).eql({ state: 'stopped', canProve: false });
    should(windowState(spec(), before, early).state).equal('stopped');
    const late = stopWatch(quietStats, at('2026-12-16T18:30:00Z'));
    should(windowState(windowed, at('2026-12-16T18:31:00Z'), late).state).equal('passed-quiet');
  });
});
