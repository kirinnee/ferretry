import { describe, it } from 'bun:test';
import should from 'should';
import { AskConflictError } from '@ferretry/core-asks/contract/v2';
import { budgetNoticesOnAsks, itemStands } from '../../../daemon/lib/budget/notices-asks.ts';
import { parseNoticeRef, staleNoticeRefs } from '../../../daemon/lib/budget/notice-standing.ts';
import type { LoginBudgetState } from '../../../daemon/lib/budget/state.ts';

type Api = NonNullable<Parameters<typeof budgetNoticesOnAsks>[0] extends () => infer A ? A : never>;

const DAY = Date.parse('2026-10-31T00:00:00Z');
/** Noon of the day before the reset. */
const NOW = DAY - 12 * 3_600_000;
const REF = 'budget:office:daily:2026-10-31T00:00:00.000Z';

function fakeAsks(rows: readonly { id: string; key: string | undefined }[], pages = 1) {
  const seen: { find: unknown[]; close: unknown[] } = { find: [], close: [] };
  const api = {
    find: async (query: { cursor?: string }) => {
      seen.find.push(query);
      const page = query.cursor === undefined ? 0 : Number(query.cursor);
      const size = Math.ceil(rows.length / pages);
      return { rows: rows.slice(page * size, (page + 1) * size), next: page + 1 < pages ? String(page + 1) : null };
    },
    show: async (id: string) => {
      const row = rows.find(entry => entry.id === id);
      return row === undefined ? undefined : { raiseKey: row.key };
    },
    close: async (id: string, input: unknown, meta: unknown) => {
      seen.close.push({ id, input, meta });
    },
  } as unknown as Api;
  return { api, seen };
}

describe('budgetNoticesOnAsks', () => {
  it('should list only OPEN items under the budget: key, with their keys, across pages', async () => {
    const { api, seen } = fakeAsks(
      [
        { id: 'A1', key: `${REF}:h6000` },
        { id: 'A2', key: undefined },
        { id: 'A3', key: `${REF.replace('office', 'home')}:h6000` },
      ],
      2,
    );
    const open = await budgetNoticesOnAsks(() => api).open();
    should(open).eql([
      { id: 'A1', ref: `${REF}:h6000` },
      { id: 'A3', ref: `${REF.replace('office', 'home')}:h6000` },
    ]);
    should(seen.find[0]).match({ keyPrefix: 'budget:', state: ['open'] });
  });

  it('should close an item as withdrawn, once per item, and do nothing without Asks', async () => {
    const { api, seen } = fakeAsks([{ id: 'A1', key: `${REF}:h6000` }]);
    const port = budgetNoticesOnAsks(() => api);
    await port.close('A1');
    should(seen.close).have.length(1);
    should(seen.close[0]).match({
      id: 'A1',
      input: { reason: 'withdrawn' },
      meta: { requestId: 'usage.budget-closed:A1' },
    });
    const none = budgetNoticesOnAsks(() => undefined);
    should(await none.open()).eql([]);
    await none.close('A1');
  });
});

describe('parseNoticeRef', () => {
  it('should read the login, period, reset and limit, and a reference from before the limit was part of it', () => {
    should(parseNoticeRef(`${REF}:h6000`)).eql({ login: 'office', period: 'daily', resetsAtMs: DAY, hardCents: 6000 });
    should(parseNoticeRef(REF)).eql({ login: 'office', period: 'daily', resetsAtMs: DAY });
    should(parseNoticeRef('budget:a.b-c_d:weekly:2026-10-31T00:00:00.000Z:h50')).match({
      login: 'a.b-c_d',
      period: 'weekly',
    });
  });

  it('should read nothing from a key that is not a limit notice', () => {
    should(parseNoticeRef('budget:office')).equal(undefined);
    should(parseNoticeRef('standing:budget:x:daily:2026-10-31T00:00:00.000Z')).equal(undefined);
    should(parseNoticeRef('budget:office:monthly:2026-10-31T00:00:00.000Z:h1')).equal(undefined);
  });
});

const state = (
  over: Partial<LoginBudgetState['periods']['daily'] & object> & { partial?: boolean } = {},
): LoginBudgetState =>
  ({
    id: 'office',
    agents: ['office'],
    timeZone: 'UTC',
    timeZoneSet: false,
    level: 'ok',
    periods: {
      daily: {
        limit: { trigger: 80, hard: 100 },
        span: { startMs: DAY - 86_400_000, endMs: DAY },
        spentUsd: 10,
        unpriced: 0,
        requests: 1,
        partial: false,
        level: 'ok',
        ...over,
      },
    },
  }) as unknown as LoginBudgetState;

describe('staleNoticeRefs', () => {
  it("should name a notice of a limit that is not the login's limit any more, and keep one that still holds", () => {
    const states = new Map([
      ['office', state({ level: 'over_hard', limit: { trigger: 80, hard: 100 }, spentUsd: 120 })],
    ]);
    should(staleNoticeRefs([`${REF}:h10000`, `${REF}:h6000`], states, true, NOW)).eql([`${REF}:h6000`]);
  });

  it('should close only the item of the login whose limit no longer holds, and keep the weekly one beside a daily one', () => {
    const over = (id: string, hard: number) => ({
      ...state({ level: 'over_hard', limit: { trigger: hard * 0.8, hard }, spentUsd: hard + 1 }),
      id,
    });
    const states = new Map([
      ['office', over('office', 100)],
      ['home', over('home', 60)],
    ]);
    const home = REF.replace('office', 'home');
    // office's limit was raised from 60 to 100 and is passed again (its 60 item is stale); home still holds its own 60.
    should(staleNoticeRefs([`${REF}:h6000`, `${REF}:h10000`, `${home}:h6000`], states, true, NOW)).eql([
      `${REF}:h6000`,
    ]);
    const weekly = 'budget:office:weekly:2026-11-02T00:00:00.000Z:h50000';
    const both = new Map([
      [
        'office',
        {
          ...state({ level: 'ok' }),
          periods: {
            daily: state({ level: 'ok' }).periods.daily,
            weekly: {
              ...state().periods.daily,
              level: 'over_hard',
              limit: { trigger: 400, hard: 500 },
              span: { startMs: DAY - 6 * 86_400_000, endMs: Date.parse('2026-11-02T00:00:00Z') },
            },
          },
        } as unknown as LoginBudgetState,
      ],
    ]);
    should(staleNoticeRefs([`${REF}:h6000`, weekly], both, true, NOW)).eql([`${REF}:h6000`]);
  });

  it('should keep every item when nothing has been measured, and when the reading is partial and not over the limit', () => {
    const under = new Map([['office', state()]]);
    should(staleNoticeRefs([`${REF}:h10000`], under, false, NOW)).eql([]);
    const partial = new Map([['office', state({ partial: true })]]);
    should(staleNoticeRefs([`${REF}:h10000`], partial, true, NOW)).eql([]);
  });

  it('should close at the reset by the clock alone, and when the limit named is not the one in effect, whatever was measured', () => {
    const states = new Map([
      ['office', state({ level: 'over_hard', limit: { trigger: 80, hard: 100 }, spentUsd: 120, partial: true })],
    ]);
    // Past its reset: closed with nothing measured at all.
    should(staleNoticeRefs([`${REF}:h10000`], states, false, DAY + 1)).eql([`${REF}:h10000`]);
    // The limit named (60) is not the one in effect (100): closed though the reading is partial and nothing is measured.
    should(staleNoticeRefs([`${REF}:h6000`], states, false, NOW)).eql([`${REF}:h6000`]);
    // The limit named IS in effect and the login is past it: kept.
    should(staleNoticeRefs([`${REF}:h10000`], states, false, NOW)).eql([]);
  });

  it('should close an item of an earlier build (no amount) only when one of this build stands for the same period, or the login is not past its limit', () => {
    const over = new Map([['office', state({ level: 'over_hard', limit: { trigger: 80, hard: 100 }, spentUsd: 120 })]]);
    should(staleNoticeRefs([REF], over, true, NOW)).eql([]);
    should(staleNoticeRefs([REF, `${REF}:h10000`], over, true, NOW)).eql([REF]);
    const under = new Map([['office', state()]]);
    should(staleNoticeRefs([REF], under, true, NOW)).eql([REF]);
    should(staleNoticeRefs([REF], under, false, NOW)).eql([]);
  });

  it('should leave a key it does not know, and name the item of a login that has no budget', () => {
    should(staleNoticeRefs(['budget:strange'], new Map(), true, NOW)).eql([]);
    should(staleNoticeRefs([`${REF}:h6000`], new Map(), false, NOW)).eql([`${REF}:h6000`]);
  });
});

describe('itemStands', () => {
  it('should take a repeated raise that Asks refuses as another wording for the item that stands', async () => {
    let calls = 0;
    await itemStands(async () => {
      calls += 1;
      throw new AskConflictError('usage.budget:x');
    });
    should(calls).equal(1);
  });

  it('should let any other refusal through: nothing is told yet', async () => {
    let seen: unknown;
    await itemStands(async () => {
      throw new Error('asks is down');
    }).catch((error: unknown) => {
      seen = error;
    });
    should((seen as Error).message).equal('asks is down');
  });

  it('should pass a raise that went through', async () => {
    await itemStands(async () => 'A1');
  });
});
