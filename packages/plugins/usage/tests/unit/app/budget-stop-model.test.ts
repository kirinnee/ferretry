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
/** What the daemon's pause says: the period that holds the login, its limit and its end. */
const pauseOf = (over: Record<string, unknown> = {}) => ({
  login: 'bud',
  phrase: 'x',
  pause: {
    period: 'daily',
    level: 'over_hard',
    limitUsd: 0.1,
    resetsAtMs: Date.parse('2026-12-24T08:00:00.000Z'),
    timeZone: 'UTC',
    ...over,
  },
});
interface Shape {
  readonly budget?: Record<string, unknown>;
  readonly pause?: ReturnType<typeof pauseOf> | null;
  readonly login?: string;
  readonly rows?: boolean;
  readonly limits?: Record<string, unknown>;
}
/** The view: a row for the login (unless `rows: false`), held by `pause` (by default a daily hard pause when a period is over). */
const view = ({
  budget = {},
  pause,
  login = 'bud',
  rows = true,
  limits = { bud: { daily: { hard: 0.1 } } },
}: Shape): BudgetsRead => {
  const held = (budget.daily as { level?: string } | undefined)?.level;
  const withPause =
    pause === undefined ? (held !== undefined && held !== 'ok' ? pauseOf() : undefined) : (pause ?? undefined);
  return readBudgets({
    limits,
    etag: 'e',
    budgets: rows
      ? [
          {
            login,
            budget: { timeZone: 'UTC', level: 'over_hard', unpriced: 0, measured: true, ...budget },
            ...(withPause === undefined ? {} : { pause: withPause }),
          },
        ]
      : [],
  })!;
};
const DAILY = { login: 'bud', hardUsd: 0.1, period: 'daily' } as const;

describe('budgetStopWords: what the page says while the login is held', () => {
  it('names the login, the limit, the amount spent and the end, in the zone of the device', () => {
    const words = budgetStopWords(DAILY, view({ budget: { daily: period() } }), 'America/Los_Angeles');
    expect(words).toEqual({
      state: 'held',
      text: 'bud hit its daily spend limit of $0.10. Spent $0.12 today. Held until Thu 12:00 AM PST.',
    });
  });

  it('says "at least" when the amount is a floor (not all use was counted, or a request had no price)', () => {
    expect(budgetStopWords(DAILY, view({ budget: { daily: period(), partial: true } }), 'UTC').text).toContain(
      'Spent at least $0.12 today.',
    );
    expect(budgetStopWords(DAILY, view({ budget: { daily: period(), unpriced: 3 } }), 'UTC').text).toContain(
      'Spent at least $0.12 today.',
    );
    expect(budgetStopWords(DAILY, view({ budget: { daily: period() } }), 'UTC').text).not.toContain('at least');
  });

  it('says the week for a weekly limit, and the end the pause names', () => {
    const weekly = { login: 'bud', hardUsd: 200, period: 'weekly' } as const;
    const words = budgetStopWords(
      weekly,
      view({
        budget: { daily: period({ level: 'ok' }), weekly: period({ spentUsd: 201.5, hard: 200 }) },
        pause: pauseOf({ period: 'weekly', limitUsd: 200, resetsAtMs: Date.parse('2026-12-28T08:00:00.000Z') }),
      }),
      'Asia/Singapore',
    );
    expect(words.text).toBe(
      'bud hit its weekly spend limit of $200.00. Spent $201.50 this week. Held until Mon, Dec 28, 4:00 PM GMT+8.',
    );
  });

  it('words the end by the zone it is given: UTC, Los Angeles and Singapore, and across a daylight-saving change', () => {
    const at = (resetsAtMs: string, zone: string) =>
      budgetStopWords(
        DAILY,
        view({ budget: { daily: period() }, pause: pauseOf({ resetsAtMs: Date.parse(resetsAtMs) }) }),
        zone,
      ).text;
    expect(at('2026-12-24T00:00:00.000Z', 'UTC')).toEndWith('Held until Thu 12:00 AM UTC.');
    expect(at('2026-12-24T00:00:00.000Z', 'America/Los_Angeles')).toEndWith('Held until Wed 4:00 PM PST.');
    expect(at('2026-12-24T00:00:00.000Z', 'Asia/Singapore')).toEndWith('Held until Thu 8:00 AM GMT+8.');
    expect(at('2026-11-01T07:00:00.000Z', 'America/Los_Angeles')).toEndWith('Held until Sun 12:00 AM PDT.');
    expect(at('2026-11-02T08:00:00.000Z', 'America/Los_Angeles')).toEndWith('Held until Mon 12:00 AM PST.');
    expect(at('2026-12-24T00:00:00.000Z', 'UTC')).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
  });

  it('still holds while only the trigger is passed: nothing new starts there, so Resume would be refused', () => {
    expect(
      budgetStopWords(
        DAILY,
        view({
          budget: { daily: period({ level: 'over_trigger' }) },
          pause: pauseOf({ level: 'over_trigger', limitUsd: 0.05 }),
        }),
        'UTC',
      ).state,
    ).toBe('held');
  });

  it('(a) names BOTH when the day reset but the weekly limit holds the login', () => {
    const words = budgetStopWords(
      DAILY,
      view({
        budget: { daily: period({ level: 'ok', spentUsd: 0 }), weekly: period({ hard: 5, spentUsd: 5.2 }) },
        pause: pauseOf({ period: 'weekly', limitUsd: 5, resetsAtMs: Date.parse('2026-12-28T08:00:00.000Z') }),
      }),
      'America/Los_Angeles',
    );
    expect(words).toEqual({
      state: 'held',
      text: 'bud hit its daily spend limit of $0.10. Now its weekly limit of $5.00 holds it until Mon, Dec 28, 12:00 AM PST.',
    });
  });

  it('(b) after a restart the hold is restored while the amount is not measured yet: it is held, and no amount is said', () => {
    const words = budgetStopWords(
      DAILY,
      view({
        budget: { measured: false, partial: true, level: 'ok', daily: period({ level: 'ok', spentUsd: 0 }) },
        pause: pauseOf(),
      }),
      'UTC',
    );
    expect(words).toEqual({
      state: 'held',
      text: 'bud hit its daily spend limit of $0.10. Held until Thu 8:00 AM UTC.',
    });
  });

  it('(c) in the first minute after a restart there is no row for the login: only the first sentence, no claim either way', () => {
    const words = budgetStopWords(DAILY, view({ rows: false }), 'UTC');
    expect(words).toEqual({ state: 'unknown', text: 'bud hit its daily spend limit of $0.10.' });
  });
});

describe('budgetStopWords: when the login is no longer held', () => {
  const free = 'bud hit its daily spend limit of $0.10. It no longer holds the login.';

  it('drops the amount and the "until" part once the row has no pause (raised, or reset)', () => {
    expect(budgetStopWords(DAILY, view({ budget: { daily: period({ level: 'ok', spentUsd: 0 }) } }), 'UTC')).toEqual({
      state: 'free',
      text: free,
    });
  });

  it('says the same when the login has no limits any more, with a row or without one', () => {
    expect(budgetStopWords(DAILY, view({ rows: false, limits: {} }), 'UTC')).toEqual({ state: 'free', text: free });
    expect(budgetStopWords(DAILY, view({ budget: {}, limits: {} }), 'UTC')).toEqual({ state: 'free', text: free });
    expect(
      budgetStopWords(
        DAILY,
        view({ budget: { daily: period() }, login: 'someone-else', limits: { 'someone-else': {} } }),
        'UTC',
      ).state,
    ).toBe('free');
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
