import { describe, it } from 'bun:test';
import should from 'should';
import { HOOK_SIGNAL_LIMIT, HookSignalLimiter } from '../../../../../daemon/lib/hook-signal/limiter.ts';

describe('how often one ferret’s harness hooks may report', () => {
  it('should admit up to the limit inside a window and refuse the next, without counting a refused one', () => {
    const limiter = new HookSignalLimiter({ reports: 3, windowMs: 1000 });
    should([0, 1, 2, 3, 4].map(at => limiter.admit('a', at))).eql([true, true, true, false, false]);
    // The window ends a full window after its first report: nothing refused moved it.
    should(limiter.admit('a', 999)).equal(false);
    should(limiter.admit('a', 1000)).equal(true);
  });

  it('should count each ferret on its own', () => {
    const limiter = new HookSignalLimiter({ reports: 1, windowMs: 1000 });
    should(limiter.admit('a', 0)).equal(true);
    should(limiter.admit('b', 0)).equal(true);
    should(limiter.admit('a', 1)).equal(false);
    should(limiter.admit('b', 1)).equal(false);
  });

  it('should hold a real ferret’s pace far under the limit, and drop ended windows once many ferrets are held', () => {
    should(HOOK_SIGNAL_LIMIT.reports).be.aboveOrEqual(10);
    const limiter = new HookSignalLimiter({ reports: 1, windowMs: 1000 });
    for (let at = 0; at < 100; at += 1) limiter.admit(`ferret-${at}`, 0);
    // A later report prunes the 100 ended windows; a ferret that reported at 0 may report again at once.
    should(limiter.admit('ferret-0', 5000)).equal(true);
    should(limiter.admit('ferret-0', 5001)).equal(false);
  });
});
