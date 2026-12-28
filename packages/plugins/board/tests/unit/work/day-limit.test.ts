/** The rule of a day limit nobody can check, apart from the board: when the owner is asked, what counts as the answer, and what a failure does. */
import { describe, expect, test } from 'bun:test';
import type { NoPriceToday } from '../../../contract/index.ts';
import { ASK_AFTER_MS, DayLimit, type DayStanding, dayOfEntry } from '../../../daemon/lib/work/day-limit.ts';
import type { WorkPlanReport } from '../../../daemon/lib/work/planner.ts';

const DAY = '2026-11-06';
const FOUND: NoPriceToday = { count: 1, ferrets: [{ ferret: 'amber' }], uncertain: 0 };

const report = (
  over: { noPrice?: NoPriceToday; code?: string; plan?: null; spendUnread?: true } = {},
): WorkPlanReport =>
  ({
    plan:
      over.plan === null
        ? null
        : { assign: [], failed: [], preempt: [], stalled: [{ card: 'F1', code: over.code ?? 'no-price', why: 'w' }] },
    ...('noPrice' in over ? { noPrice: over.noPrice } : { noPrice: FOUND }),
    ...(over.spendUnread === true ? { spendUnread: true } : {}),
  }) as unknown as WorkPlanReport;

const rig = (standing: DayStanding | 'throws' = 'none') => {
  const state = { standing, today: DAY, now: 0, failWithdraw: false };
  const did: string[] = [];
  const limit = new DayLimit({
    items: {
      standing: async day => {
        did.push(`read ${day}`);
        if (state.standing === 'throws') throw new Error('Asks is down');
        return state.standing;
      },
      raise: async (day, found) => void did.push(`raise ${day} ${String(found.count)}`),
      withdraw: async keep => {
        did.push(`withdraw but ${String(keep)}`);
        if (state.failWithdraw) throw new Error('Asks is down');
      },
    },
    today: () => state.today,
    nowMs: () => state.now,
    kick: () => void did.push('kick'),
    warn: message => void did.push(`warn: ${message}`),
  });
  const take = (): string[] => did.splice(0);
  return { state, limit, take };
};

describe('whether the board goes on', () => {
  test('only the owner’s "Go on for today" does, it is read once a day, and it ends with the day', async () => {
    for (const standing of ['none', 'open', 'left'] as const) expect(await rig(standing).limit.goesOn()).toBe(false);
    const r = rig('go-on');
    expect([await r.limit.goesOn(), await r.limit.goesOn()]).toEqual([true, true]);
    expect(r.take()).toEqual([`read ${DAY}`]);
    r.state.today = '2026-11-07';
    r.state.standing = 'none';
    expect(await r.limit.goesOn()).toBe(false);
  });

  test('an agenda that cannot be read is a no, and is said', async () => {
    const r = rig('throws');
    expect(await r.limit.goesOn()).toBe(false);
    expect(r.take()[1]).toContain('nothing starts');
  });
});

describe('when the owner is asked', () => {
  test('once the price has been missing for a while and a task waits for it', async () => {
    const r = rig();
    await r.limit.look(report());
    expect(r.take()).toEqual([`withdraw but ${DAY}`]);
    r.state.now = ASK_AFTER_MS - 1;
    await r.limit.look(report());
    expect(r.take()).toEqual([]);
    r.state.now = ASK_AFTER_MS;
    await r.limit.look(report({ code: 'capacity' }));
    expect(r.take()).toEqual([]);
    await r.limit.look(report());
    expect(r.take()).toEqual([`read ${DAY}`, `raise ${DAY} 1`]);
  });

  test('not while the day has a question already, open or answered', async () => {
    for (const standing of ['open', 'go-on', 'left'] as const) {
      const r = rig(standing);
      await r.limit.look(report());
      r.state.now = ASK_AFTER_MS;
      r.take();
      await r.limit.look(report());
      expect(r.take()).toEqual([`read ${DAY}`]);
    }
  });

  test('a price known in between starts the wait anew', async () => {
    const r = rig();
    await r.limit.look(report());
    await r.limit.look(report({ noPrice: undefined }));
    r.state.now = ASK_AFTER_MS;
    await r.limit.look(report());
    expect(r.take().filter(did => did.startsWith('raise'))).toEqual([]);
  });

  test('a plan that could not be made changes nothing; a Usage that did not answer keeps today’s question, not one of a day that is over', async () => {
    const r = rig();
    await r.limit.look(report({ plan: null, noPrice: undefined }));
    expect(r.take()).toEqual([]);
    await r.limit.look(report({ spendUnread: true, noPrice: undefined }));
    expect(r.take()).toEqual([`withdraw but ${DAY}`]);
    r.state.today = '2026-11-07';
    await r.limit.look(report({ spendUnread: true, noPrice: undefined }));
    expect(r.take()).toEqual(['withdraw but 2026-11-07']);
  });

  test('a scope that can never be read does not keep the owner from being asked about a price missing in another', async () => {
    const r = rig();
    for (let minute = 0; minute <= 24 * 60; minute += 1) {
      r.state.now = minute * 60_000;
      await r.limit.look(report({ spendUnread: true }));
      if (r.take().some(did => did.startsWith('raise'))) r.state.standing = 'open';
    }
    expect(r.state.standing).toBe('open');
  });

  test('what could not be taken back is tried again at the next look', async () => {
    const r = rig();
    r.state.failWithdraw = true;
    await r.limit.look(report({ noPrice: undefined }));
    expect(r.take()[1]).toContain('could not be asked');
    r.state.failWithdraw = false;
    await r.limit.look(report({ noPrice: undefined }));
    await r.limit.look(report({ noPrice: undefined }));
    expect(r.take()).toEqual(['withdraw but undefined']);
  });
});

describe('the answer', () => {
  const entry = `day-limit:${DAY}:n1`;
  const choose = (choice: string, byOwner = true) => ({ effect: 'choose', choice, byOwner });

  test('it is another part’s when the entry is no day of this question', () => {
    expect([dayOfEntry(entry), dayOfEntry('day-limit:x:n1'), dayOfEntry('spec:F1')]).toEqual([
      DAY,
      undefined,
      undefined,
    ]);
    expect(rig().limit.apply('spec:F1', choose('go-on'), false)).toBeUndefined();
  });

  test('either press and putting it away are taken; the plan is made again after "Go on for today" is recorded', () => {
    const r = rig();
    for (const said of [choose('go-on'), choose('wait'), { effect: 'dismiss', byOwner: true }])
      expect(r.limit.apply(entry, said, false)).toBe('applied');
    expect(r.limit.apply(entry, choose('wait'), true)).toBe('applied');
    expect(r.take()).toEqual([]);
    expect(r.limit.apply(entry, choose('go-on'), true)).toBe('applied');
    expect(r.take()).toEqual(['kick']);
  });

  test('words, another choice, a ferret, and a day that is over are refused with why', () => {
    const r = rig();
    const why = (said: Parameters<DayLimit['apply']>[1]) => r.limit.apply(entry, said, false);
    expect(why({ effect: 'done', byOwner: true })).toMatchObject({ refused: expect.stringContaining('press one') });
    expect(why(choose('more'))).toMatchObject({ refused: expect.stringContaining('press one') });
    expect(why(choose('go-on', false))).toMatchObject({ refused: expect.stringContaining('only the owner') });
    r.state.today = '2026-11-07';
    expect(why(choose('go-on'))).toMatchObject({ refused: expect.stringContaining('that day is over') });
    // Recorded before midnight and heard after it: it is the answer to that day, and nothing is refused.
    expect(r.limit.apply(entry, choose('go-on'), true)).toBe('applied');
  });
});
