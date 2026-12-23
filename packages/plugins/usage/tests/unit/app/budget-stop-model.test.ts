import { describe, expect, it } from 'bun:test';
import { type BudgetsRead, budgetStopOf, budgetStopWords, readBudgets } from '../../../app/lib/budget-stop-model.ts';
import { budgetStopReason } from '../../../contract/index.ts';

const REASON = budgetStopReason('bud', 0.1, 'daily');
const line = (act: string, actor: Record<string, unknown>, reason: string) => ({
  at: '2026-12-23T01:00:00.000Z',
  act,
  actor,
  reason,
  bootId: 'b',
});
const USAGE = { kind: 'plugin', id: 'usage' };

describe('budgetStopOf: a ferret stopped by a budget NOW', () => {
  it('reads the login, the limit and the period from the newest line when Usage stopped it', () => {
    const answer = { causes: [line('start', { kind: 'owner' }, 'first launch'), line('stop', USAGE, REASON)] };
    expect(budgetStopOf(answer)).toEqual({ login: 'bud', hardUsd: 0.1, period: 'daily' });
    expect(budgetStopOf({ causes: [line('stop', USAGE, budgetStopReason('work', 200, 'weekly'))] })).toEqual({
      login: 'work',
      hardUsd: 200,
      period: 'weekly',
    });
  });

  it('is nothing once the ferret was started or revived after the stop', () => {
    expect(
      budgetStopOf({ causes: [line('stop', USAGE, REASON), line('revive', { kind: 'owner' }, 'resume')] }),
    ).toBeUndefined();
    expect(
      budgetStopOf({ causes: [line('stop', USAGE, REASON), line('start', { kind: 'daemon' }, 'boot')] }),
    ).toBeUndefined();
  });

  it("is nothing for a stop by anyone else, a reason that is not a budget's, or an answer that does not read", () => {
    expect(budgetStopOf({ causes: [line('stop', { kind: 'owner' }, REASON)] })).toBeUndefined();
    expect(budgetStopOf({ causes: [line('stop', { kind: 'plugin', id: 'projects' }, REASON)] })).toBeUndefined();
    expect(budgetStopOf({ causes: [line('stop', USAGE, 'no reason was given')] })).toBeUndefined();
    expect(budgetStopOf({ causes: [] })).toBeUndefined();
    expect(budgetStopOf({ nope: 1 })).toBeUndefined();
    expect(budgetStopOf(null)).toBeUndefined();
  });

  it('ignores members it has never heard of, so an older page reads a newer daemon', () => {
    const extra = { ...line('stop', USAGE, REASON), newest: true };
    expect(budgetStopOf({ causes: [extra], more: 1 })).toEqual({ login: 'bud', hardUsd: 0.1, period: 'daily' });
  });
});

const period = (over: Record<string, unknown> = {}) => ({
  trigger: 0.05,
  hard: 0.1,
  spentUsd: 0.12,
  level: 'over_hard',
  startsAt: '2026-12-23T08:00:00.000Z',
  resetsAt: '2026-12-24T08:00:00.000Z',
  ...over,
});
const view = (budget: Record<string, unknown>, login = 'bud'): BudgetsRead =>
  readBudgets({
    budgets: [{ login, budget: { timeZone: 'UTC', level: 'over_hard', unpriced: 0, measured: true, ...budget } }],
  })!;
const DAILY = { login: 'bud', hardUsd: 0.1, period: 'daily' } as const;

describe('budgetStopWords: what the page says while the login is held', () => {
  it('names the login, the limit, the amount spent and the end, in the zone of the device', () => {
    const words = budgetStopWords(DAILY, view({ daily: period() }), 'America/Los_Angeles');
    expect(words).toEqual({
      held: true,
      text: 'bud hit its daily spend limit of $0.10. Spent $0.12 today. Held until Thu 12:00 AM PST.',
    });
  });

  it('says "at least" when the amount is a floor (not all use was counted, or a request had no price)', () => {
    expect(budgetStopWords(DAILY, view({ daily: period(), partial: true }), 'UTC').text).toContain(
      'Spent at least $0.12 today.',
    );
    expect(budgetStopWords(DAILY, view({ daily: period(), unpriced: 3 }), 'UTC').text).toContain(
      'Spent at least $0.12 today.',
    );
    expect(budgetStopWords(DAILY, view({ daily: period() }), 'UTC').text).not.toContain('at least');
  });

  it('says the week for a weekly limit, and reads the weekly period', () => {
    const weekly = { login: 'bud', hardUsd: 200, period: 'weekly' } as const;
    const words = budgetStopWords(
      weekly,
      view({
        daily: period({ level: 'ok' }),
        weekly: period({ spentUsd: 201.5, hard: 200, resetsAt: '2026-12-28T08:00:00.000Z' }),
      }),
      'Asia/Singapore',
    );
    expect(words.text).toBe(
      'bud hit its weekly spend limit of $200.00. Spent $201.50 this week. Held until Mon 4:00 PM GMT+8.',
    );
  });

  it('words the end by the zone it is given: UTC, Los Angeles and Singapore, and across a daylight-saving change', () => {
    const at = (resetsAt: string, zone: string) =>
      budgetStopWords(DAILY, view({ daily: period({ resetsAt }) }), zone).text;
    expect(at('2026-12-24T00:00:00.000Z', 'UTC')).toEndWith('Held until Thu 12:00 AM UTC.');
    expect(at('2026-12-24T00:00:00.000Z', 'America/Los_Angeles')).toEndWith('Held until Wed 4:00 PM PST.');
    expect(at('2026-12-24T00:00:00.000Z', 'Asia/Singapore')).toEndWith('Held until Thu 8:00 AM GMT+8.');
    expect(at('2026-11-01T07:00:00.000Z', 'America/Los_Angeles')).toEndWith('Held until Sun 12:00 AM PDT.');
    expect(at('2026-11-02T08:00:00.000Z', 'America/Los_Angeles')).toEndWith('Held until Mon 12:00 AM PST.');
    expect(at('2026-12-24T00:00:00.000Z', 'UTC')).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
  });

  it('still holds while only the trigger is passed: nothing new starts there, so Resume would be refused', () => {
    expect(budgetStopWords(DAILY, view({ daily: period({ level: 'over_trigger' }) }), 'UTC').held).toBe(true);
  });
});

describe('budgetStopWords: when the login is no longer held', () => {
  const free = 'bud hit its daily spend limit of $0.10. It no longer holds the login.';

  it('drops the amount and the "until" part once the period is within its limits (raised, or reset)', () => {
    expect(budgetStopWords(DAILY, view({ daily: period({ level: 'ok', spentUsd: 0 }) }), 'UTC')).toEqual({
      held: false,
      text: free,
    });
  });

  it('says the same when the budget was cleared, or that period was removed', () => {
    expect(budgetStopWords(DAILY, view({}), 'UTC')).toEqual({ held: false, text: free });
    expect(budgetStopWords(DAILY, readBudgets({ budgets: [] })!, 'UTC')).toEqual({ held: false, text: free });
    expect(budgetStopWords(DAILY, view({ daily: period() }, 'someone-else'), 'UTC')).toEqual({
      held: false,
      text: free,
    });
  });
});

describe('readBudgets', () => {
  it('reads nothing from an answer that is not a budget view, and ignores what it does not use', () => {
    expect(readBudgets('no')).toBeUndefined();
    expect(readBudgets({ budgets: 3 })).toBeUndefined();
    expect(readBudgets({ budgets: [], limits: {}, etag: 'x', brandNew: true })).toEqual({
      budgets: [],
      limits: {},
      etag: 'x',
      brandNew: true,
    });
  });
});
