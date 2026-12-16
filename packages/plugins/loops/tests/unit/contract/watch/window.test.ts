import { describe, test } from 'bun:test';
import should from 'should';
import { emptyStats, recordCheck, stopWatch, windowState } from '../../../../contract/index.ts';
import { at, seen, spec } from './support.ts';

const windowed = spec({ window: { until: '2026-12-16T18:00:00Z' } });
const before = at('2026-12-16T17:30:00Z');
const after = at('2026-12-16T18:00:00Z');
const quietStats = recordCheck(emptyStats(), seen(), 'quiet');

describe('windowState', () => {
  test('running until the window passes', () => {
    should(windowState(windowed, before, quietStats)).eql({ state: 'running', canProve: false });
  });

  test('a window that passed with only quiet checks may mark the make card proven', () => {
    should(windowState(windowed, after, quietStats)).eql({ state: 'passed-quiet', canProve: true });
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
    should(windowState(windowed, after, emptyStats())).eql({ state: 'passed-quiet', canProve: false });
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
