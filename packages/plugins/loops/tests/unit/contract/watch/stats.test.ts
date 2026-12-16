import { describe, test } from 'bun:test';
import should from 'should';
import { emptyStats, recordCheck, stopWatch } from '../../../../contract/index.ts';
import { at, seen, T0 } from './support.ts';

describe('recordCheck', () => {
  test('quiet checks count up and remember when the quiet began', () => {
    const one = recordCheck(emptyStats(T0), seen({ at: '2026-12-16T09:02:00Z' }), 'quiet');
    const two = recordCheck(one, seen({ at: '2026-12-16T09:03:00Z' }), 'quiet');
    should(two).containEql({ checks: 2, wakes: 0, quietRun: 2, quietSince: at('2026-12-16T09:02:00.000Z') });
    should(two.lastRunAt).equal(at('2026-12-16T09:03:00.000Z'));
  });

  test('a wake restarts the quiet run but keeps the totals', () => {
    let s = recordCheck(emptyStats(T0), seen(), 'quiet');
    s = recordCheck(s, seen({ at: '2026-12-16T17:02:00Z' }), 'wake');
    should(s).containEql({ checks: 2, wakes: 1, quietRun: 0 });
    should(s.quietSince).be.undefined();
    s = recordCheck(s, seen({ at: '2026-12-16T17:03:00Z' }), 'quiet');
    should(s.quietSince).equal(at('2026-12-16T17:03:00.000Z'));
  });

  test('failures in a row count up and reset on a good check', () => {
    let s = recordCheck(emptyStats(T0), seen({ status: 'error' }), 'wake');
    s = recordCheck(s, seen({ status: 'timeout' }), 'wake');
    should(s.failuresInARow).equal(2);
    should(recordCheck(s, seen({ value: 1 }), 'quiet').failuresInARow).equal(0);
  });

  test('the fingerprint comes from good checks only', () => {
    let s = recordCheck(emptyStats(T0), seen({ fingerprint: 'a' }), 'quiet');
    s = recordCheck(s, seen({ status: 'error', fingerprint: 'zzz' }), 'wake');
    should(s.lastFingerprint).equal('a');
  });

  test('does not change the stats it was given', () => {
    const before = emptyStats(T0);
    recordCheck(before, seen(), 'quiet');
    should(before).eql(emptyStats(T0));
  });
});

describe('stopWatch', () => {
  test('records the first stop and keeps it', () => {
    const first = stopWatch(emptyStats(T0), at('2026-12-16T18:00:00Z'));
    should(stopWatch(first, at('2026-12-16T19:00:00Z')).stoppedAt).equal(at('2026-12-16T18:00:00.000Z'));
  });
});
