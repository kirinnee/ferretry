import { describe, expect, it } from 'bun:test';
import type { CostSession, LiveCost } from '../../../contract/index.ts';
import { type CostRead, runningNow, runningNowLine } from '../../../app/features/analytics/running-now.ts';

const session = (state: string, total: CostSession['total'], status: CostSession['status'] = 'read'): CostSession =>
  ({
    id: `f-${state}-${String(Math.random())}`,
    name: 'x',
    lead: 'f-x',
    login: null,
    state,
    status,
    windows: {},
    total,
  }) as never;
const spent = (usdMicros: number, unpricedCalls = 0): CostSession['total'] => ({ usdMicros, calls: 4, unpricedCalls });
const cost = (sessions: readonly CostSession[], omitted = 0): LiveCost =>
  ({ sessions, coverage: { omitted } }) as never;
const read = (name: string, sessions: readonly CostSession[], omitted = 0): CostRead => ({
  name,
  status: 'answered',
  cost: cost(sessions, omitted),
});
const silent = (name: string): CostRead => ({ name, status: 'failed' });

describe('Running now', () => {
  it('counts the ferrets that have not stopped and adds what they cost so far', () => {
    const line = runningNowLine(
      runningNow([
        read('studio', [
          session('working', spent(8_000_000)),
          session('idle', spent(4_400_000)),
          session('stopped', spent(99_000_000)),
        ]),
      ]),
      1,
    );
    expect(line).toBe('Running now: 2 ferrets, ~$12.40 so far. They join the numbers below when they end.');
  });

  it('says one ferret in the singular', () => {
    expect(runningNowLine(runningNow([read('studio', [session('starting', spent(1_000_000))])]), 1)).toBe(
      'Running now: 1 ferret, ~$1.00 so far. It joins the numbers below when it ends.',
    );
  });

  it('says "at least" when a cost is a floor or unknown, and "not known yet" when none is known — never $0', () => {
    expect(
      runningNowLine(
        runningNow([read('studio', [session('working', spent(2_000_000, 3)), session('idle', null, 'pending')])]),
        1,
      ),
    ).toContain('2 ferrets, at least ~$2.00 so far');
    expect(runningNowLine(runningNow([read('studio', [session('working', null, 'pending')])]), 1)).toContain(
      '1 ferret, cost not known yet.',
    );
    expect(
      runningNowLine(runningNow([read('studio', [session('working', spent(1_000_000), 'partial')])]), 1),
    ).toContain('at least ~$1.00');
  });

  it('counts a cost as known only from a priced call: no calls yet, a read that stopped before one, or no price is no figure', () => {
    // "at least ~$0.00 so far" is what the contract forbids: these are not known, so the line says so.
    const none = spent(0);
    const noCalls = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
    const noPrice = { usdMicros: 0, calls: 4, unpricedCalls: 4 };
    for (const total of [none, noCalls, noPrice])
      expect(runningNowLine(runningNow([read('studio', [session('working', total)])]), 1)).toContain(
        '1 ferret, cost not known yet.',
      );
    expect(runningNowLine(runningNow([read('studio', [session('working', noCalls, 'partial')])]), 1)).toContain(
      'cost not known yet',
    );
    // A priced one beside them gives the floor of what is known.
    expect(
      runningNowLine(runningNow([read('studio', [session('working', spent(1_000_000)), session('idle', noPrice)])]), 1),
    ).toContain('2 ferrets, at least ~$1.00 so far');
  });

  it('says "at least" for the count when the list was cut, and "none listed" when nothing running is in a cut list', () => {
    expect(runningNowLine(runningNow([read('studio', [session('working', spent(1_000_000))], 40)]), 1)).toContain(
      'at least 1 ferret,',
    );
    expect(runningNowLine(runningNow([read('studio', [], 5)]), 1)).toBe('Running now: none listed.');
    expect(runningNowLine(runningNow([read('studio', [])]), 1)).toBe('Running now: no ferrets.');
  });

  it('names a machine that did not answer, and says "not known" when none did', () => {
    const line = runningNowLine(
      runningNow([read('studio', [session('working', spent(1_000_000))]), silent('mini')]),
      2,
    );
    expect(line).toContain('mini did not answer, so its ferrets are not counted.');
    expect(runningNowLine(runningNow([silent('studio')]), 1)).toBe('Running now: not known, no machine answered.');
    expect(runningNowLine(runningNow([read('studio', []), silent('mini')]), 2)).toBe(
      'Running now: no ferrets. mini did not answer, so its ferrets are not counted.',
    );
  });
});
