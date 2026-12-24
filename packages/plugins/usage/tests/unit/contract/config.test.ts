import { describe, expect, it } from 'bun:test';
import { USAGE_CONFIG, usageLoosens } from '../../../contract/config.ts';

describe('usageLoosens', () => {
  it('holds a FIRST file that switches the public feed on, because a missing file means a private feed', () => {
    // Arrange / Act
    const sentences = usageLoosens(undefined, { publicFeed: true });

    // Assert
    expect(sentences).toEqual(['the usage feed is served to callers with no credential']);
  });

  it('lets a first file that keeps the feed private, or only adds budgets, through', () => {
    expect(usageLoosens(undefined, {})).toEqual([]);
    expect(usageLoosens(undefined, { publicFeed: false })).toEqual([]);
    expect(usageLoosens(undefined, { budgets: { work: { daily: { trigger: 5, hard: 9 } } } })).toEqual([]);
  });

  it('holds only the feed in a first file that adds budgets and switches the feed on', () => {
    const sentences = usageLoosens(undefined, { publicFeed: true, budgets: { work: { daily: { hard: 9 } } } });

    expect(sentences).toEqual(['the usage feed is served to callers with no credential']);
  });

  it('holds a later switch-on, and nothing when the feed was already public or goes private', () => {
    expect(usageLoosens({}, { publicFeed: true })).toHaveLength(1);
    expect(usageLoosens({ publicFeed: false }, { publicFeed: true })).toHaveLength(1);
    expect(usageLoosens({ publicFeed: true }, { publicFeed: true })).toEqual([]);
    expect(usageLoosens({ publicFeed: true }, { publicFeed: false })).toEqual([]);
  });

  it('holds a raised or removed budget limit and lets a lowered or added one through', () => {
    const before = { budgets: { work: { daily: { trigger: 5, hard: 9 } } } };

    expect(usageLoosens(before, { budgets: { work: { daily: { trigger: 6, hard: 9 } } } })).toHaveLength(1);
    expect(usageLoosens(before, { budgets: { work: { daily: { trigger: 5 } } } })).toHaveLength(1);
    expect(usageLoosens(before, {})).toHaveLength(2);
    expect(
      usageLoosens(before, { budgets: { work: { daily: { trigger: 4, hard: 8 }, weekly: { hard: 50 } } } }),
    ).toEqual([]);
  });

  it('says each budget change in one plain sentence, true for every combination of levels', () => {
    const say = (before: object, after: object) =>
      usageLoosens({ budgets: { walk: before } }, { budgets: { walk: after } });

    expect(say({ daily: { trigger: 5 } }, { daily: { trigger: 50 } })).toEqual([
      'Login walk: no new ferrets start once $50.00 a day is spent (was $5.00)',
    ]);
    expect(say({ daily: { hard: 10 } }, { daily: { hard: 100 } })).toEqual([
      'Login walk: everything on it stops once $100.00 a day is spent (was $10.00)',
    ]);
    expect(say({ weekly: { hard: 10.5 } }, { weekly: { hard: 20.25 } })).toEqual([
      'Login walk: everything on it stops once $20.25 a week is spent (was $10.50)',
    ]);
    expect(say({ weekly: { trigger: 1 } }, { weekly: { trigger: 2 } })).toEqual([
      'Login walk: no new ferrets start once $2.00 a week is spent (was $1.00)',
    ]);
    // trigger removed: a hard limit of the SAME period that is unchanged is named; none left says so
    expect(say({ daily: { trigger: 5, hard: 10 } }, { daily: { hard: 10 } })).toEqual([
      'Login walk: new ferrets may start until the daily hard limit of $10.00 (was $5.00)',
    ]);
    expect(say({ weekly: { trigger: 5, hard: 10 } }, { weekly: { hard: 10 } })).toEqual([
      'Login walk: new ferrets may start until the weekly hard limit of $10.00 (was $5.00)',
    ]);
    // the hard limit raised in the same edit: TWO sentences, each true for the new file
    expect(say({ daily: { trigger: 5, hard: 10 } }, { daily: { hard: 100 } })).toEqual([
      'Login walk: new ferrets may start until the daily hard limit of $100.00 (was $5.00)',
      'Login walk: everything on it stops once $100.00 a day is spent (was $10.00)',
    ]);
    // daily and weekly are each said on their own
    expect(
      say(
        { daily: { trigger: 5, hard: 10 }, weekly: { trigger: 50, hard: 100 } },
        { daily: { hard: 10 }, weekly: { hard: 100 } },
      ),
    ).toEqual([
      'Login walk: new ferrets may start until the daily hard limit of $10.00 (was $5.00)',
      'Login walk: new ferrets may start until the weekly hard limit of $100.00 (was $50.00)',
    ]);
    expect(say({ daily: { trigger: 5 } }, {})).toEqual([
      'Login walk: new ferrets are no longer held back by a daily limit (was $5.00)',
    ]);
    // a hard limit of ANOTHER period does not count
    expect(say({ daily: { trigger: 5 } }, { weekly: { hard: 100 } })).toEqual([
      'Login walk: new ferrets are no longer held back by a daily limit (was $5.00)',
    ]);
    // hard removed: a trigger that stays, or nothing left
    expect(say({ daily: { trigger: 5, hard: 10 } }, { daily: { trigger: 5 } })).toEqual([
      'Login walk: running ferrets are no longer stopped by a daily limit (was $10.00)',
    ]);
    expect(say({ weekly: { hard: 10 } }, {})).toEqual(['Login walk: no weekly limit stops it any more (was $10.00)']);
    expect(say({ daily: { trigger: 5, hard: 10 } }, {})).toEqual([
      'Login walk: new ferrets are no longer held back by a daily limit (was $5.00)',
      'Login walk: no daily limit stops it any more (was $10.00)',
    ]);
  });

  it('shows an amount rounding would hide as the number written, and two decimals only when exact', () => {
    const say = (before: number, after: number) =>
      usageLoosens(
        { budgets: { walk: { daily: { hard: before } } } },
        { budgets: { walk: { daily: { hard: after } } } },
      );
    const stops = (now: string, was: string) =>
      `Login walk: everything on it stops once $${now} a day is spent (was $${was})`;

    expect(say(5, 6)).toEqual([stops('6.00', '5.00')]);
    expect(say(5, 5.004)).toEqual([stops('5.004', '5.00')]);
    expect(say(0.001, 0.002)).toEqual([stops('0.002', '0.001')]);
    expect(say(1234.5, 1234.56)).toEqual([stops('1234.56', '1234.50')]);
    expect(say(1e-21, 2e-21)).toEqual([stops('2e-21', '1e-21')]);
    expect(say(1e21, 2e21)).toEqual([stops('2e+21', '1e+21')]);
    // two tiny but different limits never read the same
    expect(say(0.001, 0.002)).not.toEqual(say(0.001, 0.003));
    expect(say(0.001, 0.0012)).not.toEqual(say(0.001, 0.0013));
  });

  it('never shortens a login id, and says every login on its own line in the order of the file', () => {
    const long = 'a-login-with-a-very-very-long-name-that-goes-on-and-on';
    const before = { budgets: { alpha: { daily: { hard: 1 } }, [long]: { weekly: { trigger: 2 } } } };
    const after = { budgets: { alpha: { daily: { hard: 2 } } } };

    expect(usageLoosens(before, after)).toEqual([
      'Login alpha: everything on it stops once $2.00 a day is spent (was $1.00)',
      `Login ${long}: new ferrets are no longer held back by a weekly limit (was $2.00)`,
    ]);
  });

  it('holds EVERY time-zone change as v4 does: the first zone set, one changed and one removed', () => {
    expect(usageLoosens(undefined, { timeZone: 'America/Los_Angeles' })).toEqual([
      "budgets now reset in America/Los_Angeles instead of the host's time zone",
    ]);
    expect(usageLoosens({}, { timeZone: 'Pacific/Kiritimati' })).toEqual([
      "budgets now reset in Pacific/Kiritimati instead of the host's time zone",
    ]);
    expect(usageLoosens({ timeZone: 'UTC' }, { timeZone: 'Asia/Singapore' })).toEqual([
      'budgets now reset in Asia/Singapore instead of UTC',
    ]);
    expect(usageLoosens({ timeZone: 'UTC' }, {})).toEqual(["budgets now reset in the host's time zone instead of UTC"]);
  });

  it('holds nothing when the zone is unchanged or absent on both sides, whatever else moves', () => {
    expect(usageLoosens(undefined, {})).toEqual([]);
    expect(usageLoosens({}, {})).toEqual([]);
    expect(usageLoosens({ timeZone: 'UTC' }, { timeZone: 'UTC' })).toEqual([]);
    const before = { timeZone: 'UTC', budgets: { work: { daily: { hard: 10 } } } };
    expect(usageLoosens(before, { timeZone: 'UTC', budgets: { work: { daily: { hard: 5 } } } })).toEqual([]);
  });

  it('is the loosens function the declared config carries', () => {
    expect(USAGE_CONFIG.loosens).toBe(usageLoosens);
  });
});
