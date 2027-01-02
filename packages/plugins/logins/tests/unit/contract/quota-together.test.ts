/**
 * What is left, all logins together (`contract/quota-together.ts`): the rules of the number, one row each. Every name and number
 * here is invented. The clock and the zone are passed in, never read.
 */
import type { Instant } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import { burnRowsOf, PAUSED_COUNTED, QUOTA_TOGETHER_NOTE, quotaTogether } from '../../../contract/quota-together.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';

/** Sunday 2026-11-01, 10:00 AM in Los Angeles is 17:00 UTC (daylight time ended that morning, so PST: 18:00 UTC). */
const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const ZONE = 'America/Los_Angeles';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;

const SIGNED_OUT = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'not_signed_in',
  explanation: 'x',
  lastCheckInconclusive: false,
} as const;

interface Week {
  readonly used?: number;
  readonly reset?: number;
  readonly five?: number;
  readonly fiveReset?: number;
  /** When the reading was taken (`usage.at`). */
  readonly at?: number;
}
const usage = (week: Week): LoginView['usage'] => ({
  ...(week.at === undefined ? {} : { at: iso(week.at) }),
  fiveHour: {
    ...(week.five === undefined ? {} : { usedPercent: week.five }),
    ...(week.fiveReset === undefined ? {} : { resetsAt: iso(week.fiveReset) }),
  },
  weekly: {
    ...(week.used === undefined ? {} : { usedPercent: week.used }),
    ...(week.reset === undefined ? {} : { resetsAt: iso(week.reset) }),
  },
});

/** A Claude sign-in of this app (its own store), so two of them are two sign-ins. */
const claude = (id: string, label: string, week: Week, extra: Partial<LoginView> = {}): LoginView =>
  sampleLogin(id, { store: 'ferretry', label, usage: usage(week), ...extra });
const codex = (id: string, label: string, week: Week, extra: Partial<LoginView> = {}): LoginView =>
  sampleLogin(id, { harness: 'codex', harnesses: ['codex'], store: 'ferretry', label, usage: usage(week), ...extra });

const envLogin = (
  id: string,
  preset: string,
  quotaSource: NonNullable<LoginView['environment']>['quotaSource'],
  windows: NonNullable<NonNullable<LoginView['usage']['provider']>['windows']>,
  extra: Partial<LoginView> = {},
): LoginView =>
  sampleLogin(id, {
    store: 'environment',
    environment: {
      preset: { id, label: preset, docs: 'https://example.invalid/docs' },
      variables: [],
      quotaSource,
      missingSecrets: [],
      test: { available: false, reason: 'no' },
    },
    usage: {
      fiveHour: {},
      weekly: {},
      provider: { source: quotaSource, via: 'endpoint', windows, exhausted: false, unverified: false, at: iso(NOW) },
    },
    ...extra,
  });

const kindOf = (logins: readonly LoginView[], id: string, now = NOW) => {
  const kind = quotaTogether(logins, now, ZONE).kinds.find(k => k.id === id);
  if (kind === undefined) throw new Error(`no kind ${id}`);
  return kind;
};

describe('the number of a kind', () => {
  it('says nothing for no logins', () => {
    expect(quotaTogether([], NOW, ZONE).kinds).toEqual([]);
  });

  it('is the week left of a lone login', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 60, reset: NOW + 2 * DAY })], 'claude');
    expect(kind).toMatchObject({ label: 'Claude', percent: 40, counted: 1, of: 1, weighed: false });
  });

  it('is the mean over the logins that count, rounded once', () => {
    const logins = [
      claude('ada', 'ada', { used: 60, reset: NOW + DAY }),
      claude('bea', 'bea', { used: 40, reset: NOW + 2 * DAY }),
      claude('cy', 'cy', { used: 67, reset: NOW + 3 * DAY }),
    ];
    // left 40, 60, 33: mean 44.33
    expect(kindOf(logins, 'claude').percent).toBe(44);
  });

  it('reads the week, never the five hours', () => {
    const kind = kindOf(
      [claude('ada', 'ada', { used: 10, reset: NOW + DAY, five: 95, fiveReset: NOW + HOUR })],
      'claude',
    );
    expect(kind.percent).toBe(90);
  });

  it('counts a login that is full as 100 and one that is empty as 0, not as unknown', () => {
    const full = kindOf([claude('ada', 'ada', { used: 0, reset: NOW + DAY })], 'claude');
    const empty = kindOf([claude('ada', 'ada', { used: 100, reset: NOW + DAY })], 'claude');
    expect(full.percent).toBe(100);
    expect(empty.percent).toBe(0);
  });

  it('holds used above 100 at 0 left', () => {
    expect(kindOf([claude('ada', 'ada', { used: 130, reset: NOW + DAY })], 'claude').percent).toBe(0);
  });

  it('counts a login paused by its own money limit, and says so', () => {
    const paused = claude(
      'ada',
      'ada',
      { used: 20, reset: NOW + DAY },
      {
        budget: {
          timeZone: ZONE,
          timeZoneSet: true,
          level: 'over_hard',
          unpriced: 0,
          measured: true,
          daily: { hard: 5, spentUsd: 6, level: 'over_hard', startsAt: iso(NOW - HOUR), resetsAt: iso(NOW + HOUR) },
        },
      },
    );
    const kind = kindOf([paused], 'claude');
    expect(kind.percent).toBe(80);
    expect(kind.members[0]).toMatchObject({ id: 'ada', paused: true, weekWords: 'week 80% left' });
  });

  it('says no week under a login whose row already shows it', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 20, reset: NOW + DAY })], 'claude');
    expect(kind.members[0]?.weekWords).toBeUndefined();
  });
});

describe('what does not count is named, never 0', () => {
  const ok = claude('ada', 'ada', { used: 50, reset: NOW + DAY });

  it('a signed-out login', () => {
    const kind = kindOf([ok, claude('bea', 'bea', { used: 0, reset: NOW + DAY }, { status: SIGNED_OUT })], 'claude');
    expect(kind.percent).toBe(50);
    expect(kind).toMatchObject({ counted: 1, of: 2 });
    expect(kind.leftOut).toEqual([
      { id: 'bea', name: 'bea', reason: 'signed-out', words: 'signed out', needs: 'sign-in' },
    ]);
  });

  it('a login that is a key says "needs a key", as the signed-out lines do', () => {
    const key = envLogin('glm-one', 'Z.AI GLM', 'zai-coding-plan', [], { status: SIGNED_OUT });
    expect(kindOf([key], 'glm').leftOut[0]).toMatchObject({
      reason: 'signed-out',
      words: 'needs a key',
      needs: 'key',
    });
  });

  it('a login that is switched off', () => {
    const off = claude('bea', 'bea', { used: 0, reset: NOW + DAY }, { disabled: { source: 'login' } });
    const kind = kindOf([ok, off], 'claude');
    expect(kind.percent).toBe(50);
    expect(kind.leftOut[0]).toMatchObject({ id: 'bea', reason: 'switched-off', words: 'switched off' });
  });

  it('a login that was read but has no week says so, and a press could not change that: no button for it', () => {
    const kind = kindOf([ok, claude('bea', 'bea', { five: 10, fiveReset: NOW + HOUR })], 'claude');
    expect(kind.percent).toBe(50);
    expect(kind.leftOut[0]).toMatchObject({ id: 'bea', reason: 'no-week', words: 'no weekly number' });
    expect(kind.missing).toBe('1 no weekly number');
    const alone = kindOf([claude('bea', 'bea', { five: 10, fiveReset: NOW + HOUR })], 'claude');
    expect(alone.checkIds).toEqual([]);
    expect(alone.nothing).toBe('other');
  });

  it('a login with nothing read at all is not known yet, and a press can read it', () => {
    const alone = kindOf([claude('bea', 'bea', {})], 'claude');
    expect(alone.leftOut[0]).toMatchObject({ reason: 'not-measured', words: 'not known yet' });
  });

  it('a week whose reset has passed since the last reading', () => {
    const kind = kindOf([ok, claude('bea', 'bea', { used: 90, reset: NOW - 3 * HOUR })], 'claude');
    expect(kind.percent).toBe(50);
    expect(kind.leftOut[0]).toMatchObject({
      id: 'bea',
      reason: 'refilled-not-read',
      words: 'refilled Sunday 7:00 AM, not read since',
    });
  });

  it('a reset exactly now has passed', () => {
    const kind = kindOf([claude('bea', 'bea', { used: 90, reset: NOW })], 'claude');
    expect(kind.leftOut[0]?.reason).toBe('refilled-not-read');
  });

  it('gives no number when nothing counts, only the names and the reasons', () => {
    const kind = kindOf(
      [
        claude('ada', 'ada', {}, { status: SIGNED_OUT }),
        claude('bea', 'bea', { five: 3 }),
        claude('cy', 'cy', { used: 5, reset: NOW - 1 }),
      ],
      'claude',
    );
    expect(kind.percent).toBeUndefined();
    expect(kind).toMatchObject({ counted: 0, of: 3, refreshes: [] });
    expect(kind.leftOut.map(l => l.reason)).toEqual(['signed-out', 'no-week', 'refilled-not-read']);
    expect(kind.next).toBeUndefined();
  });

  it('names a signed-out login first by its reason even when it has a week', () => {
    const both = claude(
      'ada',
      'ada',
      { used: 5, reset: NOW + DAY },
      { status: SIGNED_OUT, disabled: { source: 'login' } },
    );
    expect(kindOf([both], 'claude').leftOut[0]?.reason).toBe('signed-out');
  });
});

describe('an old reading is not believed', () => {
  it('drops the five-hour line when its reset has passed: that window is full again', () => {
    const past = claude('ada', 'ada', { used: 10, reset: NOW + DAY, five: 92, fiveReset: NOW - HOUR });
    expect(kindOf([past], 'claude').members[0]?.fiveHour).toBeUndefined();
    const edge = claude('ada', 'ada', { used: 10, reset: NOW + DAY, five: 92, fiveReset: NOW });
    expect(kindOf([edge], 'claude').members[0]?.fiveHour).toBeUndefined();
  });

  it('does not count a week with no reset time that was read more than 7 days ago, and says how long', () => {
    const old = claude('ada', 'ada', { used: 10, at: NOW - 9 * DAY - HOUR });
    const kind = kindOf([claude('bea', 'bea', { used: 50, reset: NOW + DAY }), old], 'claude');
    expect(kind).toMatchObject({ percent: 50, counted: 1, of: 2 });
    expect(kind.leftOut[0]).toMatchObject({ id: 'ada', reason: 'not-read-recently', words: 'not read for 9 days' });
  });

  it('counts a week with no reset time that was read 7 days ago or less, or whose age is not known', () => {
    expect(kindOf([claude('ada', 'ada', { used: 10, at: NOW - 7 * DAY })], 'claude').percent).toBe(90);
    expect(kindOf([claude('ada', 'ada', { used: 10 })], 'claude').percent).toBe(90);
  });

  it('does not age a week that has a reset time ahead: the reset is the clock', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 10, reset: NOW + DAY, at: NOW - 30 * DAY })], 'claude');
    expect(kind.percent).toBe(90);
  });

  it('drops a five-hour line with no reset time that is older than 5 hours, keeps a newer one', () => {
    const old = claude('ada', 'ada', { used: 10, reset: NOW + DAY, five: 95, at: NOW - 6 * HOUR });
    const fresh = claude('bea', 'bea', { used: 10, reset: NOW + DAY, five: 95, at: NOW - 4 * HOUR });
    const unknown = claude('cy', 'cy', { used: 10, reset: NOW + DAY, five: 95 });
    const kind = kindOf([old, fresh, unknown], 'claude');
    expect(kind.members.map(m => m.fiveHour)).toEqual([undefined, '5 h · week 90% left', '5 h · week 90% left']);
  });

  it('reads the age of a provider reading from the provider, not from the login row', () => {
    const old = envLogin('glm-one', 'Z.AI GLM', 'zai-coding-plan', [{ label: 'week', usedPercent: 20 }], {});
    const stale = {
      ...old,
      usage: { ...old.usage, provider: { ...old.usage.provider!, at: iso(NOW - 9 * DAY) } },
    } as LoginView;
    expect(kindOf([stale], 'glm').leftOut[0]).toMatchObject({
      reason: 'not-read-recently',
      words: 'not read for 9 days',
    });
  });

  it('takes the percent and the reset from the same window', () => {
    const mixed = claude(
      'ada',
      'ada',
      { used: 40 },
      {
        usage: {
          fiveHour: {},
          weekly: { usedPercent: 40 },
          provider: {
            source: 'none',
            via: 'endpoint',
            windows: [{ label: 'week', usedPercent: 70, resetsAt: iso(NOW + DAY) }],
            exhausted: false,
            unverified: false,
            at: iso(NOW),
          },
        },
      },
    );
    const kind = kindOf([mixed], 'claude');
    expect(kind.percent).toBe(60);
    expect(kind.refreshes).toEqual([]);
  });
});

describe('the points of a refresh', () => {
  it('are the rounded number after minus the rounded number before, and add up', () => {
    const logins = [
      claude('ada', 'ada', { used: 60, reset: NOW + DAY }), // 40 left
      claude('bea', 'bea', { used: 20, reset: NOW + 2 * DAY }), // 80 left
    ];
    const kind = kindOf(logins, 'claude');
    expect(kind.percent).toBe(60);
    expect(kind.refreshes.map(r => r.points)).toEqual([30, 10]);
    expect(kind.next?.points).toBe(30);
  });

  it('add up through rounding to what the page will show', () => {
    const logins = [
      claude('ada', 'ada', { used: 67, reset: NOW + DAY }),
      claude('bea', 'bea', { used: 67, reset: NOW + 2 * DAY }),
      claude('cy', 'cy', { used: 67, reset: NOW + 3 * DAY }),
    ];
    const kind = kindOf(logins, 'claude');
    expect(kind.percent).toBe(33);
    expect(kind.refreshes.map(r => r.points)).toEqual([22, 23, 22]);
    expect(kind.refreshes.reduce((sum, r) => sum + r.points, 0)).toBe(100 - 33);
  });

  it('are taken along the list in time order, whatever order the logins came in', () => {
    const logins = [
      claude('late', 'late', { used: 20, reset: NOW + 2 * DAY }),
      claude('soon', 'soon', { used: 60, reset: NOW + DAY }),
    ];
    const kind = kindOf(logins, 'claude');
    expect(kind.refreshes.map(r => r.names)).toEqual([['soon'], ['late']]);
    expect(kind.refreshes.map(r => r.points)).toEqual([30, 10]);
  });

  it('put two logins that refill in the same minute on one line with both names', () => {
    const logins = [
      claude('ada', 'ada', { used: 60, reset: NOW + DAY + 5_000 }),
      claude('bea', 'bea', { used: 80, reset: NOW + DAY + 40_000 }),
    ];
    const kind = kindOf(logins, 'claude');
    expect(kind.refreshes).toHaveLength(1);
    expect(kind.refreshes[0]).toMatchObject({ names: ['ada', 'bea'], points: 70 });
    expect(kind.percent).toBe(30);
  });

  it('keep a refresh that gives 0 in the full list but never make it the next one', () => {
    const logins = [
      claude('full', 'full', { used: 0, reset: NOW + DAY }),
      claude('half', 'half', { used: 50, reset: NOW + 2 * DAY }),
    ];
    const kind = kindOf(logins, 'claude');
    expect(kind.refreshes.map(r => r.points)).toEqual([0, 25]);
    expect(kind.next?.names).toEqual(['half']);
    expect(kind.next?.points).toBe(25);
  });

  it('have no next refresh when every refresh gives 0', () => {
    const kind = kindOf([claude('full', 'full', { used: 0, reset: NOW + DAY })], 'claude');
    expect(kind.refreshes).toHaveLength(1);
    expect(kind.next).toBeUndefined();
  });

  it('count a login without a reset time and leave it out of the list', () => {
    const logins = [claude('ada', 'ada', { used: 60 }), claude('bea', 'bea', { used: 20, reset: NOW + DAY })];
    const kind = kindOf(logins, 'claude');
    expect(kind).toMatchObject({ percent: 60, counted: 2 });
    expect(kind.refreshes.map(r => r.names)).toEqual([['bea']]);
    expect(kind.refreshes[0]?.points).toBe(10); // (40 + 100) / 2 = 70
  });

  it('say the names inside a kind by label alone, the full name where a login has no label', () => {
    const bare = sampleLogin('bare', { store: 'ferretry', usage: usage({ used: 50, reset: NOW + DAY }) });
    const logins = [claude('ada', 'ada', { used: 60, reset: NOW + 2 * DAY }), bare];
    const kind = kindOf(logins, 'claude');
    expect(kind.refreshes.map(r => r.names)).toEqual([['Claude'], ['ada']]);
    // A reader that cannot see the columns hears the full names.
    expect(kind.refreshes[1]?.words).toContain('Claude · ada');
  });

  it('give a short time for a narrow column', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 83, reset: NOW + DAY })], 'claude');
    expect(kind.next?.whenShort).toBe('Mon 10:00 AM');
    const far = kindOf([claude('ada', 'ada', { used: 83, reset: NOW + 7 * DAY })], 'claude');
    expect(far.next?.whenShort).toBe('Sun Nov 8 10:00 AM');
  });

  it('say the line as the person reads it', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 83, reset: NOW + DAY })], 'claude');
    expect(kind.next?.words).toBe('Monday 10:00 AM · Claude · ada · room back 83%');
  });
});

describe('the time words', () => {
  const one = (resetIn: number) =>
    kindOf([claude('ada', 'ada', { used: 50, reset: NOW + resetIn })], 'claude').next?.when;

  it('say the weekday and the time in the zone', () => {
    expect(one(3 * HOUR)).toBe('Sunday 1:00 PM');
    expect(one(5 * DAY)).toBe('Friday 10:00 AM');
  });

  it('add the date past six days', () => {
    expect(one(6 * DAY)).toBe('Saturday 10:00 AM');
    expect(one(6 * DAY + HOUR)).toBe('Saturday Nov 7 11:00 AM');
    expect(one(7 * DAY)).toBe('Sunday Nov 8 10:00 AM');
  });

  it('use the zone it is given', () => {
    const kind = quotaTogether([claude('ada', 'ada', { used: 50, reset: NOW + 3 * HOUR })], NOW, 'UTC').kinds[0];
    expect(kind?.next?.when).toBe('Sunday 9:00 PM');
  });
});

describe('one sign-in counts once', () => {
  it('counts every store: host login of one tool as the same sign-in', () => {
    const host = (id: string, label: string) =>
      sampleLogin(id, { store: 'host', label, usage: usage({ used: 50, reset: NOW + DAY }) });
    const kind = kindOf([host('main', 'main'), host('copy', 'copy')], 'claude');
    expect(kind).toMatchObject({ counted: 1, of: 1, percent: 50 });
    expect(kind.members).toHaveLength(1);
    expect(kind.sameSignIn).toEqual([{ id: 'copy', as: 'Claude · main' }]);
    expect(kind.members[0]?.resets).toBe('refills Mon 10:00 AM');
  });

  it('does not merge a host sign-in of Claude with one of Codex', () => {
    const claudeHost = sampleLogin('c', { store: 'host', usage: usage({ used: 50, reset: NOW + DAY }) });
    const codexHost = sampleLogin('x', {
      harness: 'codex',
      harnesses: ['codex'],
      store: 'host',
      usage: usage({ used: 10, reset: NOW + DAY }),
    });
    const result = quotaTogether([claudeHost, codexHost], NOW, ZONE).kinds;
    expect(result.map(k => k.id)).toEqual(['claude', 'chatgpt']);
  });

  it('does not merge two logins by their email: two organisations are two quotas', () => {
    const a = claude('ada', 'org-a', { used: 50, reset: NOW + DAY }, { email: 'same@example.invalid' });
    const b = claude('bea', 'org-b', { used: 70, reset: NOW + DAY }, { email: 'same@example.invalid' });
    expect(kindOf([a, b], 'claude')).toMatchObject({ counted: 2, of: 2, percent: 40 });
  });

  it('does not count a host login twice when the first one is signed out and the next is not', () => {
    const first = sampleLogin('main', {
      store: 'host',
      usage: usage({ used: 50, reset: NOW + DAY }),
      status: SIGNED_OUT,
    });
    const second = sampleLogin('copy', { store: 'host', usage: usage({ used: 50, reset: NOW + DAY }) });
    expect(kindOf([first, second], 'claude')).toMatchObject({ of: 1 });
  });
});

describe('the kinds', () => {
  const week = (used: number, extra: Record<string, unknown> = {}) => [
    { label: 'week' as const, unit: 'tokens' as const, usedPercent: used, resetsAt: iso(NOW + DAY), ...extra },
  ];

  it('are Claude, ChatGPT (Codex), GLM and MiniMax, never mixed', () => {
    const logins = [
      codex('cx', 'cx', { used: 10, reset: NOW + DAY }),
      claude('ada', 'ada', { used: 60, reset: NOW + DAY }),
      envLogin('glm-one', 'Z.AI GLM', 'zai-coding-plan', week(20)),
      envLogin('mm-one', 'MiniMax', 'minimax-token-plan', week(30)),
    ];
    const kinds = quotaTogether(logins, NOW, ZONE).kinds;
    expect(kinds.map(k => [k.id, k.label, k.percent])).toEqual([
      ['claude', 'Claude', 40],
      ['chatgpt', 'ChatGPT (Codex)', 90],
      ['glm', 'GLM', 80],
      ['minimax', 'MiniMax', 70],
    ]);
  });

  it('put a one-year Claude token (provider anthropic) with the Claude sign-ins', () => {
    const token = envLogin('claude-token', 'Claude token', 'none', [], {
      provider: 'anthropic',
      usage: usage({ used: 30, reset: NOW + DAY }),
    });
    const kind = kindOf([claude('ada', 'ada', { used: 50, reset: NOW + DAY }), token], 'claude');
    expect(kind).toMatchObject({ counted: 2, of: 2, percent: 60 });
  });

  it('give another provider with a measured week its own kind under its preset label', () => {
    const other = envLogin('kimi-one', 'Moon Plan', 'litellm-key-info', week(25));
    const kind = quotaTogether([other], NOW, ZONE).kinds[0];
    expect(kind).toMatchObject({ label: 'Moon Plan', percent: 75 });
  });

  it('leave a money login out: it is money, as today', () => {
    const money = envLogin('cash', 'DeepSeek', 'deepseek-balance', [], {
      usage: {
        fiveHour: {},
        weekly: {},
        provider: {
          source: 'deepseek-balance',
          via: 'endpoint',
          windows: [],
          balance: { amount: 12.4, currency: 'USD' },
          exhausted: false,
          unverified: false,
          at: iso(NOW),
        },
      },
    });
    expect(quotaTogether([money], NOW, ZONE).kinds).toEqual([]);
  });

  it('reads a provider week when the login row has none', () => {
    const kind = kindOf([envLogin('glm-one', 'Z.AI GLM', 'zai-coding-plan', week(20))], 'glm');
    expect(kind.next?.names).toEqual(['Z.AI GLM']);
  });

  it('names a GLM login that has no week as not measured, inside GLM', () => {
    const kind = kindOf([envLogin('glm-one', 'Z.AI GLM', 'zai-coding-plan', [])], 'glm');
    expect(kind.percent).toBeUndefined();
    expect(kind.leftOut[0]?.reason).toBe('not-measured');
  });
});

describe('no number yet (right after an update every login of the computer itself stands here)', () => {
  const hostOf = (id: string, harness: 'claude' | 'codex', extra: Partial<LoginView> = {}): LoginView =>
    sampleLogin(id, {
      store: 'host',
      label: id,
      usage: usage({}),
      ...(harness === 'codex' ? { harness: 'codex', harnesses: ['codex'] } : {}),
      ...extra,
    } as Partial<LoginView>);

  it('one Claude and one Codex of the computer own, nothing measured: calm words, no note', () => {
    const result = quotaTogether([hostOf('main', 'claude'), hostOf('desk', 'codex')], NOW, ZONE);
    expect(result.kinds.map(kind => [kind.id, kind.percent, kind.nothing])).toEqual([
      ['claude', undefined, 'not-known'],
      ['chatgpt', undefined, 'not-known'],
    ]);
    expect(result.kinds.flatMap(kind => kind.leftOut.map(out => out.words))).toEqual([
      'not known yet',
      'not known yet',
    ]);
    expect(result.note).toBe('');
  });

  it('one login not known yet is enough for "Not known yet", with a login signed out beside it', () => {
    const kind = kindOf([hostOf('main', 'claude'), claude('bea', 'bea', {}, { status: SIGNED_OUT })], 'claude');
    expect(kind.nothing).toBe('not-known');
    expect(kind.leftOut.map(out => out.reason)).toEqual(['not-measured', 'signed-out']);
  });

  it('one login refilled and not read since, or not read lately, is "not known" too: a press can read it', () => {
    const refilled = kindOf([claude('ada', 'ada', { used: 90, reset: NOW - 3 * HOUR })], 'claude');
    expect(refilled).toMatchObject({ nothing: 'not-known', checkIds: ['ada'] });
    expect(refilled.leftOut[0]?.reason).toBe('refilled-not-read');
    const old = kindOf([claude('ada', 'ada', { used: 10, at: NOW - 9 * DAY - HOUR })], 'claude');
    expect(old).toMatchObject({ nothing: 'not-known', checkIds: ['ada'] });
    expect(old.leftOut[0]?.reason).toBe('not-read-recently');
  });

  it('signed out alone, switched off alone and no weekly number alone stay "other": nothing a press could bring', () => {
    expect(kindOf([claude('ada', 'ada', {}, { status: SIGNED_OUT })], 'claude').nothing).toBe('other');
    expect(
      kindOf([claude('ada', 'ada', { used: 0, reset: NOW + DAY }, { disabled: { source: 'login' } })], 'claude')
        .nothing,
    ).toBe('other');
    expect(kindOf([claude('ada', 'ada', { five: 10, fiveReset: NOW + HOUR })], 'claude').nothing).toBe('other');
  });

  it('no login of the kind is not known yet: no "Not known yet" (nothing), the rows say why', () => {
    const signedOnly = kindOf([claude('bea', 'bea', {}, { status: SIGNED_OUT })], 'claude');
    expect(signedOnly.nothing).toBe('other');
    expect(signedOnly.leftOut).toHaveLength(1);
  });

  it('a kind with a number says no reason, and the note stands again', () => {
    const result = quotaTogether(
      [hostOf('main', 'claude', { usage: usage({ used: 64, reset: NOW + DAY }) })],
      NOW,
      ZONE,
    );
    expect(result.kinds[0]).toMatchObject({ percent: 36 });
    expect(result.kinds[0]?.nothing).toBeUndefined();
    expect(result.note).toBe(QUOTA_TOGETHER_NOTE);
  });
});

describe('the five hours', () => {
  it('shows on the login row only where it is tighter than the week', () => {
    const tight = claude('ada', 'ada', { used: 10, reset: NOW + DAY, five: 92, fiveReset: NOW + 100 * MIN });
    const loose = claude('bea', 'bea', { used: 50, reset: NOW + DAY, five: 20, fiveReset: NOW + 100 * MIN });
    const kind = kindOf([tight, loose], 'claude');
    expect(kind.members[0]?.fiveHour).toBe('5 h, refills in 1 h 40 min · week 90% left');
    expect(kind.members[0]?.fiveLeft).toBe(8);
    expect(kind.members[1]?.fiveHour).toBeUndefined();
    expect(kind.percent).toBe(70);
  });

  it('is not shown when the two are equal', () => {
    const kind = kindOf(
      [claude('ada', 'ada', { used: 50, reset: NOW + DAY, five: 50, fiveReset: NOW + HOUR })],
      'claude',
    );
    expect(kind.members[0]?.fiveHour).toBeUndefined();
  });

  it('says no reset when the five hours have none', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 10, reset: NOW + DAY, five: 95 })], 'claude');
    expect(kind.members[0]?.fiveHour).toBe('5 h · week 90% left');
  });
});

describe('plan size', () => {
  const sized = (id: string, used: number, limit: number | undefined, unit: 'tokens' | 'prompts' = 'tokens') =>
    envLogin(id, `GLM ${id}`, 'zai-coding-plan', [
      {
        label: 'week',
        unit,
        usedPercent: used,
        ...(limit === undefined ? {} : { limit }),
        resetsAt: iso(NOW + DAY),
      },
    ]);

  it('weighs by the limit only when every counted login reports one in the same unit', () => {
    const kind = kindOf([sized('big', 50, 300), sized('small', 100, 100)], 'glm');
    // left 50 of 300 and 0 of 100: (50*300 + 0*100) / 400 = 37.5
    expect(kind).toMatchObject({ weighed: true, percent: 38 });
    expect(quotaTogether([sized('big', 50, 300), sized('small', 100, 100)], NOW, ZONE).note).toContain(
      'Weighed by plan size',
    );
  });

  it('counts the same when one login reports no limit', () => {
    const kind = kindOf([sized('big', 50, 300), sized('small', 100, undefined)], 'glm');
    expect(kind).toMatchObject({ weighed: false, percent: 25 });
  });

  it('counts the same when the units differ', () => {
    const kind = kindOf([sized('big', 50, 300), sized('small', 100, 100, 'prompts')], 'glm');
    expect(kind).toMatchObject({ weighed: false, percent: 25 });
  });

  it('weighs the points the same way', () => {
    const kind = kindOf([sized('big', 50, 300), sized('small', 100, 100)], 'glm');
    expect(kind.refreshes.reduce((sum, r) => sum + r.points, 0)).toBe(100 - 38);
  });

  it('never weighs Claude sign-ins, which report no limit', () => {
    const kind = kindOf([claude('ada', 'ada', { used: 50, reset: NOW + DAY })], 'claude');
    expect(kind.weighed).toBe(false);
  });

  it('says every login counts the same otherwise', () => {
    expect(quotaTogether([claude('ada', 'ada', { used: 50, reset: NOW + DAY })], NOW, ZONE).note).toBe(
      QUOTA_TOGETHER_NOTE,
    );
    expect(QUOTA_TOGETHER_NOTE).toBe('Every login counts the same. Plan sizes are not known.');
  });
});

describe('the words of the card (josey, pictures2)', () => {
  it('says a login its own limit holds still counts', () => {
    expect(PAUSED_COUNTED).toBe('Paused by your limit, counted');
  });
});

describe('Check now and who is missing (NOON round)', () => {
  const signedOut = (id: string) => claude(id, id, {}, { status: SIGNED_OUT });

  it('names who is missing from the count, the signed-out first', () => {
    const kind = kindOf(
      [claude('ada', 'ada', { used: 60, reset: NOW + DAY }), claude('cy', 'cy', {}), signedOut('bea')],
      'claude',
    );
    expect(kind).toMatchObject({ counted: 1, of: 3, missing: '1 signed out, 1 not known yet' });
    // The kind has a number, so there is nothing for a press to bring.
    expect(kind.checkIds).toEqual([]);
  });

  it('says nobody is missing when everyone counts', () => {
    expect(kindOf([claude('ada', 'ada', { used: 60, reset: NOW + DAY })], 'claude').missing).toBe('');
  });

  it('lists the logins a press reads: those of a kind with no number that nobody has measured', () => {
    const kind = kindOf([claude('ada', 'ada', {}), claude('cy', 'cy', {}), signedOut('bea')], 'claude');
    expect(kind.percent).toBeUndefined();
    expect(kind.checkIds).toEqual(['ada', 'cy']);
  });

  it('never lists a key: an environment login can not be checked, so no button and nothing asked', () => {
    const key = (id: string) => envLogin(id, 'GLM', 'zai-coding-plan', []);
    const glm = kindOf([key('glm-a')], 'glm');
    expect(glm.percent).toBeUndefined();
    expect(glm.checkIds).toEqual([]);
    // One key and one signed-in login of one kind: only the signed-in one is checked.
    const claudeKind = kindOf(
      [claude('ada', 'ada', {}), sampleLogin('api', { store: 'environment', provider: 'anthropic', label: 'api' })],
      'claude',
    );
    expect(claudeKind.checkIds).toEqual(['ada']);
  });

  it('lists a login its own act says can not be checked as not checkable', () => {
    const refused = claude('ada', 'ada', {}, { checkNow: { available: false, reason: 'nothing to check' } });
    expect(kindOf([refused], 'claude').checkIds).toEqual([]);
  });

  it('lists none for a kind where only signed-out logins stand', () => {
    expect(kindOf([signedOut('bea')], 'claude').checkIds).toEqual([]);
  });

  it('says two logins that refill in the same minute stand together, and why', () => {
    const kind = kindOf(
      [claude('ada', 'ada', { used: 60, reset: NOW + DAY }), claude('bea', 'bea', { used: 40, reset: NOW + DAY })],
      'claude',
    );
    const first = kind.refreshes[0];
    expect(first?.names).toEqual(['ada', 'bea']);
    expect(first?.words).toContain('refill at the same time');
    expect(first?.words).toContain(' and ');
    expect(first?.words).not.toContain(' + ');
  });
});

describe('the one total (Status)', () => {
  // The wire refuses a harness Logins has no behaviour for (`harness-words.ts`), so the row is built past the schema: the contract
  // is ready for the day a third program is listed, and says "does not tell us" for it.
  const agy = (id: string): LoginView =>
    ({
      ...sampleLogin(id, { store: 'host' }),
      harness: 'antigravity',
      harnesses: ['antigravity'],
    }) as unknown as LoginView;

  it('is the mean over every login that counts, each the same, whatever its plan', () => {
    const { total } = quotaTogether(
      [
        claude('ada', 'ada', { used: 29, reset: NOW + 2 * DAY }),
        codex('bea', 'bea', { used: 45, reset: NOW + 3 * DAY }),
        envLogin('glm', 'GLM', 'zai-coding-plan', [{ label: 'week', usedPercent: 78, resetsAt: iso(NOW + DAY) }]),
      ],
      NOW,
      ZONE,
    );
    // left 71, 55, 22: mean 49.33
    expect(total).toMatchObject({ percent: 49, counted: 3, of: 3, missing: '' });
  });

  it('has no number when nothing counts, and says who is missing', () => {
    const { total } = quotaTogether([claude('ada', 'ada', {}, { status: SIGNED_OUT })], NOW, ZONE);
    expect(total.percent).toBeUndefined();
    expect(total).toMatchObject({ counted: 0, of: 1, missing: '1 signed out' });
  });

  it('draws one row for each login, in the order the list came, with its plan as the tag and its two windows', () => {
    const { rows } = quotaTogether(
      [
        codex('bea', 'bea', { used: 45, reset: NOW + 3 * DAY, five: 10, fiveReset: NOW + HOUR }),
        claude('ada', 'ada', { used: 29, reset: NOW + 2 * DAY }),
      ],
      NOW,
      ZONE,
    );
    expect(rows.map(row => row.id)).toEqual(['bea', 'ada']);
    expect(rows[0]).toMatchObject({ plan: 'ChatGPT (Codex)', kindId: 'chatgpt', counts: true, week: 55, five: 90 });
    expect(rows[1]).toMatchObject({ plan: 'Claude', counts: true, week: 71 });
    expect(rows[1]?.five).toBeUndefined();
  });

  it('names a program that cannot tell what is left, draws no number for it and does not count it', () => {
    const { total, rows, kinds } = quotaTogether(
      [claude('ada', 'ada', { used: 29, reset: NOW + DAY }), agy('agy')],
      NOW,
      ZONE,
    );
    expect(rows.find(row => row.id === 'agy')).toMatchObject({
      plan: 'Antigravity',
      counts: false,
      reason: 'does-not-tell',
      words: 'does not tell us',
    });
    expect(rows.find(row => row.id === 'agy')?.week).toBeUndefined();
    expect(kinds.find(kind => kind.label === 'Antigravity')?.percent).toBeUndefined();
    expect(total).toMatchObject({ percent: 71, counted: 1, of: 2, missing: '1 do not tell us' });
    // nothing a press could bring: it is not offered
    expect(total.checkIds).toEqual([]);
  });

  it('counts a sign-in shared by several runtimes once: one row', () => {
    const host = (id: string) => sampleLogin(id, { store: 'host', usage: usage({ used: 50, reset: NOW + DAY }) });
    const { rows, total } = quotaTogether([host('main'), host('copy')], NOW, ZONE);
    expect(rows).toHaveLength(1);
    expect(total).toMatchObject({ counted: 1, of: 1, percent: 50 });
  });

  it('gives the next refresh over every login: the points the total gains and how many logins refill', () => {
    const { total } = quotaTogether(
      [
        claude('ada', 'ada', { used: 29, reset: NOW + 2 * HOUR }),
        codex('bea', 'bea', { used: 45, reset: NOW + 2 * DAY }),
      ],
      NOW,
      ZONE,
    );
    // 63 now; ada back to 100: (100 + 55) / 2 = 77.5, which rounds to 78
    expect(total.percent).toBe(63);
    expect(total.next).toEqual({ at: NOW + 2 * HOUR, when: '12:00 PM', points: 15, logins: 1, after: 78 });
  });

  it('says a refresh on another day with its weekday', () => {
    const { total } = quotaTogether([claude('ada', 'ada', { used: 29, reset: NOW + 2 * DAY })], NOW, ZONE);
    expect(total.next).toMatchObject({ when: 'Tue 10:00 AM', points: 29, logins: 1 });
  });

  it('says which weeks filled again today and are not read since, and what the number gains once they are', () => {
    const { total } = quotaTogether(
      [
        claude('ada', 'ada', { used: 29, reset: NOW + 2 * DAY }),
        claude('bea', 'bea', { used: 50, reset: NOW - 2 * HOUR }),
      ],
      NOW,
      ZONE,
    );
    // ada 71 counts; bea refilled at 9:00 AM today, not read since: (71 + 100) / 2 = 85.5, which rounds to 86
    expect(total).toMatchObject({ percent: 71, counted: 1, of: 2, missing: '1 not read since its refill' });
    expect(total.back).toEqual({ logins: 1, points: 15 });
  });

  it('does not call a refill of yesterday "back today"', () => {
    const { total } = quotaTogether(
      [
        claude('ada', 'ada', { used: 29, reset: NOW + 2 * DAY }),
        claude('bea', 'bea', { used: 50, reset: NOW - 20 * HOUR }),
      ],
      NOW,
      ZONE,
    );
    expect(total.back).toBeUndefined();
  });

  it('lists the logins a press can read, whatever their plan, and never a key', () => {
    const { total } = quotaTogether(
      [claude('ada', 'ada', {}), codex('bea', 'bea', {}), envLogin('glm', 'GLM', 'zai-coding-plan', [])],
      NOW,
      ZONE,
    );
    expect(total.checkIds).toEqual(['ada', 'bea']);
  });

  it('names a login by its email on the screen and keeps the plain name beside it', () => {
    const { rows } = quotaTogether(
      [claude('ada', 'work', { used: 29, reset: NOW + DAY }, { email: 'ada@studio.example' })],
      NOW,
      ZONE,
    );
    expect(rows[0]?.name).toBe('Claude · work');
    expect(rows[0]?.screen).toEqual({ name: 'ada@studio.example', own: 'work' });
  });

  it('tells two logins of one program with one email apart by a quiet second tag', () => {
    const same = (id: string, label: string) =>
      claude(id, label, { used: 29, reset: NOW + DAY }, { email: 'ada@studio.example' });
    const { rows } = quotaTogether([same('a', 'Studio Co'), same('b', 'Work Ltd')], NOW, ZONE);
    expect(rows.map(row => row.screen)).toEqual([
      { name: 'ada@studio.example', also: 'Studio Co' },
      { name: 'ada@studio.example', also: 'Work Ltd' },
    ]);
  });

  it('shows the size of the plan only where the program says it', () => {
    const { rows } = quotaTogether(
      [
        sampleLogin('bea', {
          harness: 'codex',
          harnesses: ['codex'],
          store: 'ferretry',
          usage: usage({ used: 45, reset: NOW + DAY }),
          status: {
            word: 'ready',
            label: 'Ready',
            reason: 'access_current',
            explanation: 'x',
            lastCheckInconclusive: false,
            planType: 'plus',
          },
        }),
        claude('ada', 'ada', { used: 29, reset: NOW + DAY }),
      ],
      NOW,
      ZONE,
    );
    expect(rows[0]?.size).toBe('Plus');
    expect(rows[1]?.size).toBeUndefined();
  });
});

describe('the next refresh and the sentence under the total', () => {
  const week = (used: number, reset?: number, five?: { used: number; reset?: number }): Week => ({
    used,
    ...(reset === undefined ? {} : { reset }),
    ...(five === undefined ? {} : { five: five.used, ...(five.reset === undefined ? {} : { fiveReset: five.reset }) }),
  });

  it('says the number after the refresh: the percent plus the points, made here', () => {
    const { total } = quotaTogether(
      [claude('ada', 'ada', week(29, NOW + 2 * DAY)), codex('bea', 'bea', week(45, NOW + 3 * DAY))],
      NOW,
      ZONE,
    );
    expect(total.percent).toBe(63);
    expect(total.next).toMatchObject({ when: 'Tue 10:00 AM', points: 15, after: 78, logins: 1 });
  });

  it('puts two weeks that refill in the same minute into one step, and the after-number counts both', () => {
    const { total } = quotaTogether(
      [
        claude('ada', 'ada', week(40, NOW + DAY)),
        claude('bea', 'bea', week(60, NOW + DAY + 20_000)),
        claude('cy', 'cy', week(0, NOW + 5 * DAY)),
      ],
      NOW,
      ZONE,
    );
    // 60, 40, 100: the mean is 67; both refilled: (100 + 100 + 100) / 3 = 100
    expect(total.percent).toBe(67);
    expect(total.next).toMatchObject({ points: 33, after: 100, logins: 2 });
  });

  it('has no next step where no login below 100% has a time, and where every login is full', () => {
    const none = quotaTogether([claude('ada', 'ada', week(40))], NOW, ZONE).total;
    expect(none.next).toBeUndefined();
    expect(none.percent).toBe(60);
    const mixed = quotaTogether(
      [claude('ada', 'ada', week(60)), claude('bea', 'bea', week(0, NOW + DAY))],
      NOW,
      ZONE,
    ).total;
    expect(mixed.next).toBeUndefined();
    expect(mixed.percent).toBe(70);
    const full = quotaTogether(
      [claude('ada', 'ada', week(0)), claude('bea', 'bea', week(0, NOW + DAY))],
      NOW,
      ZONE,
    ).total;
    expect(full.next).toBeUndefined();
    expect(full.percent).toBe(100);
  });

  it('gives the five hours their own time in the row, today as a time and another day with its weekday; a window with no time has none', () => {
    const { rows } = quotaTogether(
      [
        claude('ada', 'ada', week(20, NOW + 2 * DAY, { used: 60, reset: NOW + 2 * HOUR })),
        claude('bea', 'bea', week(20, undefined, { used: 60 })),
      ],
      NOW,
      ZONE,
    );
    expect(rows[0]).toMatchObject({
      five: 40,
      week: 80,
      fiveResets: 'fresh again 12:00\u00a0PM',
      resets: 'fresh again Tue 10:00\u00a0AM',
    });
    expect(rows[1]?.fiveResets).toBeUndefined();
    expect(rows[1]?.resets).toBeUndefined();
  });

  it('keeps the time together: the space before AM or PM is a non-breaking one, also with a date more than six days ahead', () => {
    const { rows } = quotaTogether([claude('ada', 'ada', week(20, NOW + 8 * DAY))], NOW, ZONE);
    expect(rows[0]?.resets).toMatch(/^fresh again [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{1,2}:\d{2}\u00a0(AM|PM)$/u);
  });

  it('says the average of every login that counts, and "4 of 7" with some missing', () => {
    const all = quotaTogether([claude('ada', 'ada', week(40)), claude('bea', 'bea', week(60))], NOW, ZONE).total;
    expect(all.line).toBe('Average of 2 logins. Plans differ in size, so it is a guide.');
    const some = quotaTogether(
      [
        claude('ada', 'ada', week(40)),
        claude('bea', 'bea', week(60)),
        claude('cy', 'cy', week(0), { status: SIGNED_OUT }),
      ],
      NOW,
      ZONE,
    ).total;
    expect(some.line).toBe('Average of 2 of 3 logins. Plans differ in size, so it is a guide.');
    expect(some.missing).toBe('1 signed out');
  });
});

describe('a number that is old', () => {
  const week = { used: 40, reset: NOW + 3 * DAY };
  const rests = {
    word: 'refresh_due',
    label: 'Refresh due',
    reason: 'access_expired_refreshable',
    explanation: 'x',
    lastCheckInconclusive: false,
  } as const;

  it('says its own age on its row once it is older than an hour, and a check is offered for it', () => {
    const { rows, total } = quotaTogether(
      [
        claude('ada', 'ada', { ...week, at: NOW - HOUR }),
        claude('bo', 'bo', { ...week, at: NOW - HOUR - MIN }),
        codex('cy', 'cy', { ...week, at: NOW - 26 * HOUR }),
        claude('dee', 'dee', week),
      ],
      NOW,
      ZONE,
    );
    expect(rows.map(row => row.age)).toEqual([undefined, 'read 1 h ago', 'read 1 day ago', undefined]);
    expect(total.checkIds).toEqual(['bo', 'cy']);
  });

  it('a Claude login whose key has run out keeps its number and its age, and no check is offered: it could bring nothing', () => {
    const view = (status: LoginView['status']) =>
      quotaTogether([claude('ada', 'ada', { ...week, at: NOW - DAY }, { status })], NOW, ZONE);
    expect(view(rests).rows[0]).toMatchObject({ counts: true, age: 'read 1 day ago', resting: true });
    expect(view(rests).total.checkIds).toEqual([]);
    // The key was renewed: the button is back with the next list.
    const renewed = view({ ...rests, word: 'ready', reason: 'not_checked_yet' });
    expect(renewed.rows[0]?.resting).toBeUndefined();
    expect(renewed.total.checkIds).toEqual(['ada']);
    // Codex has a renewal of its own: a press renews it, so the button stays.
    const due = quotaTogether([codex('cy', 'cy', { ...week, at: NOW - DAY }, { status: rests })], NOW, ZONE);
    expect(due.total.checkIds).toEqual(['cy']);
  });

  it('offers no check either for one that rests and does not count, never read or refilled since', () => {
    const { rows, total, kinds } = quotaTogether(
      [
        claude('ada', 'ada', {}, { status: rests }),
        claude('bo', 'bo', { used: 90, reset: NOW - HOUR, at: NOW - DAY }, { status: rests }),
      ],
      NOW,
      ZONE,
    );
    expect(rows.map(row => [row.counts, row.resting, row.age])).toEqual([
      [false, true, undefined],
      [false, true, undefined],
    ]);
    expect([total.checkIds, kinds[0]?.checkIds]).toEqual([[], []]);
  });

  it('the top line does not take the age of a login that is used up until a refill still ahead, unless all of them are', () => {
    const usedUp = claude('ada', 'ada', { used: 100, reset: NOW + 2 * DAY, at: NOW - DAY });
    const fresh = claude('bo', 'bo', { ...week, at: NOW - MIN });
    expect(quotaTogether([usedUp, fresh], NOW, ZONE).total.oldestReadAt).toBe(NOW - MIN);
    expect(quotaTogether([usedUp], NOW, ZONE).total.oldestReadAt).toBe(NOW - DAY);
    // Used up with no refill known: it may have moved.
    const open = claude('cy', 'cy', { used: 100, at: NOW - 2 * DAY });
    expect(quotaTogether([open, fresh], NOW, ZONE).total.oldestReadAt).toBe(NOW - 2 * DAY);
  });
});

describe('the age of the total', () => {
  it('is the OLDEST counted reading, and absent when any counted one has no known age', () => {
    const week = { used: 40, reset: NOW + 3 * DAY };
    const aged = quotaTogether(
      [claude('ada', 'ada', { ...week, at: NOW - 5 * HOUR }), claude('bo', 'bo', { ...week, at: NOW - MIN })],
      NOW,
      ZONE,
    );
    expect(aged.total.oldestReadAt).toBe(NOW - 5 * HOUR);
    const unknown = quotaTogether(
      [claude('ada', 'ada', week), claude('bo', 'bo', { ...week, at: NOW - MIN })],
      NOW,
      ZONE,
    );
    expect(unknown.total.oldestReadAt).toBeUndefined();
    expect(quotaTogether([], NOW, ZONE).total.oldestReadAt).toBeUndefined();
  });
});

describe('the logins the spending bars add up (one owner: the page’s own blocks)', () => {
  const ultra = (id: string, label: string, extra: Partial<LoginView> = {}): LoginView => {
    const base = claude(id, label, { used: 40, reset: NOW + DAY }, extra);
    return { ...base, status: { ...base.status, planType: 'ultra' } };
  };

  it('a Claude login counts with its plan’s size; a plan that is not known counts with none', () => {
    const rows = burnRowsOf([ultra('ada', 'ada'), claude('bea', 'bea', { used: 10, reset: NOW + DAY })], NOW);
    expect(rows.map(row => [row.id, row.kindId, row.size])).toEqual([
      ['ada', 'claude', 10],
      ['bea', 'claude', undefined],
    ]);
  });
  it('a key of another maker run in claude-code or in Codex is in no Claude or ChatGPT line', () => {
    const glm = envLogin('glm-one', 'Z.AI GLM', 'zai-coding-plan', [{ label: 'week', usedPercent: 20 }]);
    const mini = envLogin('mm-one', 'MiniMax', 'minimax-token-plan', [{ label: 'week', usedPercent: 30 }], {
      harness: 'codex',
      harnesses: ['codex'],
    });
    expect(burnRowsOf([ultra('ada', 'ada'), glm, mini], NOW).map(row => row.id)).toEqual(['ada']);
  });
  it('a signed-out and a switched-off login are not there, so "you have" never holds them', () => {
    const out = claude('out', 'out', { used: 0, reset: NOW + DAY }, { status: SIGNED_OUT });
    const off = claude('off', 'off', { used: 0, reset: NOW + DAY }, { disabled: { source: 'login' } });
    expect(burnRowsOf([ultra('ada', 'ada'), out, off], NOW).map(row => row.id)).toEqual(['ada']);
  });
  it('two host logins of one tool are one sign-in and count once', () => {
    const host = (id: string) =>
      sampleLogin(id, { store: 'host', label: id, usage: usage({ used: 50, reset: NOW + DAY }) });
    expect(burnRowsOf([host('main'), host('copy')], NOW)).toHaveLength(1);
  });
  it('a ChatGPT login is worth by its plan, by price: Plus 1, Pro 100 5, Pro 200 10, Pro 500 25 credits; any other word or none is not known', () => {
    const plan = (word: string | undefined) => {
      const base = codex('cx', 'cx', { used: 30, reset: NOW + DAY });
      return { ...base, status: { ...base.status, planType: word } };
    };
    const size = (word: string | undefined) => burnRowsOf([plan(word)], NOW).map(row => [row.kindId, row.size]);
    expect(size('plus')).toEqual([['chatgpt', 1]]);
    expect(size('prolite')).toEqual([['chatgpt', 5]]);
    expect(size('pro')).toEqual([['chatgpt', 10]]);
    expect(size('promax')).toEqual([['chatgpt', 25]]);
    for (const word of ['team', 'business', 'free', 'zeta', 'toString', undefined])
      expect(size(word)).toEqual([['chatgpt', undefined]]);
  });
  it('a Codex Pro plan is shown by Codex’s own name (Pro 100, Pro 200, Pro 500), a Claude Pro is just Pro', () => {
    const named = (word: string) => {
      const base = codex('cx', 'cx', { used: 30, reset: NOW + DAY });
      return quotaTogether([{ ...base, status: { ...base.status, planType: word } }], NOW).rows[0]?.size;
    };
    expect([named('prolite'), named('pro'), named('promax'), named('plus'), named('zeta')]).toEqual([
      'Pro 100',
      'Pro 200',
      'Pro 500',
      'Plus',
      'Zeta',
    ]);
  });
  it('the name is the page’s own', () => {
    const logins = [ultra('ada', 'Ada Studio')];
    expect(burnRowsOf(logins, NOW)[0]?.name).toBe(quotaTogether(logins, NOW).rows[0]?.screen.name);
  });
});
