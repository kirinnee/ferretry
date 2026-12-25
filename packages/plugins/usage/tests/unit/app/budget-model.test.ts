import { describe, expect, it } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { LoginBudget } from '../../../contract/index.ts';
import { budgetMeterRows, budgetScopeNote, budgetZoneWords } from '../../../app/lib/budget-model.ts';

const budget = (over: Partial<LoginBudget>): LoginBudget => ({
  timeZone: 'Asia/Singapore',
  timeZoneSet: true,
  level: 'ok',
  unpriced: 0,
  measured: true,
  ...over,
});

/** A winter day in every row, so "the hour" is the same wherever the tests run (summer time has its own row). */
const WINTER = Date.parse('2026-12-25T12:00:00Z');
const SUMMER = Date.parse('2026-07-01T12:00:00Z');

describe('budgetZoneWords', () => {
  it('should say whose zone the days are counted in once there is no budget yet', () => {
    expect(budgetZoneWords(undefined, 'Europe/London')).toMatch(
      /counted in your zone \((?:GMT|BST|GMT\+1), Europe\/London\) once you save/u,
    );
    expect(budgetZoneWords(undefined, 'America/Los_Angeles')).toMatch(
      /counted in your zone \(P[SD]T, America\/Los_Angeles\) once you save/u,
    );
    expect(budgetZoneWords(undefined, 'UTC')).toContain('counted in your zone (UTC) once you save');
  });

  it('should say the zone usage.yaml names when the file sets one', () => {
    expect(budgetZoneWords(budget({ timeZoneSet: true }), 'Europe/London', 'Asia/Singapore', false, WINTER)).toBe(
      'The day ends at 4:00 PM. Days are counted in Asia/Singapore (written in usage.yaml); weeks start on Monday.',
    );
  });

  it('should say the zone usage.yaml names even for a login with no budget yet', () => {
    expect(budgetZoneWords(undefined, 'Europe/London', 'Asia/Tokyo', false, WINTER)).toBe(
      'The day ends at 3:00 PM. Days are counted in Asia/Tokyo (written in usage.yaml); weeks start on Monday.',
    );
  });

  it('should not name a zone the file no longer names (the measurement still carries it)', () => {
    expect(budgetZoneWords(budget({ timeZoneSet: true }), 'Europe/London')).toContain('this machine’s own zone');
    expect(budgetZoneWords(budget({ timeZoneSet: true }), 'Europe/London')).not.toContain('Asia/Singapore');
  });

  it('should say it is the machine’s own zone, and what saving here would write, when the file sets none', () => {
    expect(budgetZoneWords(budget({ timeZoneSet: false }), 'Europe/London', undefined, false, WINTER)).toMatch(
      /^The day ends at 4:00 PM\. Days are counted in Asia\/Singapore, this machine’s own zone; weeks start on Monday\. Saving here writes yours \((?:GMT|BST|GMT\+1), Europe\/London\)\.$/u,
    );
  });
});

describe('budgetZoneWords: the hour the day ends, in the reader’s own zone', () => {
  it('should say midnight when the days are counted in the zone the reader is in', () => {
    expect(
      budgetZoneWords(
        budget({ timeZone: 'Europe/London', timeZoneSet: false }),
        'Europe/London',
        undefined,
        false,
        WINTER,
      ),
    ).toMatch(
      /^The day ends at midnight\. Days are counted in Europe\/London, this machine’s own zone; weeks start on Monday\./u,
    );
    expect(budgetZoneWords(undefined, 'America/Los_Angeles', undefined, false, WINTER)).toMatch(
      /^The day ends at midnight\. Days are counted in your zone \(.+\) once you save, weeks start on Monday;/u,
    );
  });

  it('should say the hour in the reader’s zone when the budget is counted in another, whichever way it is set', () => {
    const utc = budget({ timeZone: 'UTC', timeZoneSet: false });
    expect(budgetZoneWords(utc, 'America/Los_Angeles', undefined, false, WINTER)).toMatch(
      /^The day ends at 4:00 PM\. /u,
    );
    expect(budgetZoneWords(utc, 'America/Los_Angeles', 'UTC', false, WINTER)).toMatch(/^The day ends at 4:00 PM\. /u);
    // A time zone that is only WAITING for the owner: the days are still counted in the machine's, and the hour is said first.
    expect(budgetZoneWords(utc, 'America/Los_Angeles', undefined, true, WINTER)).toMatch(
      /^The day ends at 4:00 PM\. Days are counted in UTC, this machine’s own zone; weeks start on Monday\. A time zone is waiting for you\.$/u,
    );
    expect(budgetZoneWords(undefined, 'America/Los_Angeles', undefined, true, WINTER)).toBe(
      'The day ends at midnight. Weeks start on Monday. A time zone is waiting for you.',
    );
  });

  it('should follow summer time and say half hours', () => {
    const utc = budget({ timeZone: 'UTC', timeZoneSet: false });
    expect(budgetZoneWords(utc, 'America/Los_Angeles', undefined, false, SUMMER)).toMatch(
      /^The day ends at 5:00 PM\. /u,
    );
    expect(budgetZoneWords(utc, 'Asia/Kolkata', undefined, false, WINTER)).toMatch(/^The day ends at 5:30 AM\. /u);
    expect(budgetZoneWords(budget({}), 'UTC', 'Asia/Kolkata', false, WINTER)).toMatch(/^The day ends at 6:30 PM\. /u);
  });

  it('should use the budget’s own reset instant when it has one', () => {
    const own = budget({
      timeZone: 'Asia/Singapore',
      daily: {
        spentUsd: 1,
        level: 'ok',
        startsAt: instantFromEpochMs(Date.parse('2026-12-25T16:00:00.000Z')),
        resetsAt: instantFromEpochMs(Date.parse('2026-12-26T09:00:00.000Z')),
      },
    });
    expect(budgetZoneWords(own, 'UTC', undefined, false, WINTER)).toMatch(/^The day ends at 9:00 AM\. /u);
  });

  it('should leave the sentence out, and still read, when a zone is not one the browser knows', () => {
    const words = budgetZoneWords(
      budget({ timeZone: 'Nowhere/Land', timeZoneSet: false }),
      'Europe/London',
      undefined,
      false,
      WINTER,
    );
    expect(words).not.toContain('The day ends');
    expect(words).toContain('weeks start on Monday');
  });

  it('should leave the sentence out too when the reader’s own zone is not one the browser knows', () => {
    const words = budgetZoneWords(
      budget({ timeZone: 'UTC', timeZoneSet: false }),
      'Nowhere/Land',
      undefined,
      false,
      WINTER,
    );
    expect(words).not.toContain('The day ends');
    expect(words).toContain('Days are counted in UTC, this machine’s own zone; weeks start on Monday');
  });
});

describe('budgetScopeNote', () => {
  it('should name this machine only, and nothing more when every request had a price', () => {
    expect(budgetScopeNote(budget({ unpriced: 0, requests: 40 }), 'laptop')).toBe(
      'Spent on laptop only · Sub-agents are not counted yet',
    );
  });

  it('should count the requests without a price while most still have one', () => {
    expect(budgetScopeNote(budget({ unpriced: 2, requests: 40 }), 'laptop')).toBe(
      'Spent on laptop only · Sub-agents are not counted yet · 2 requests without a price, so the amount is at least that and the hard limit can act late',
    );
  });

  it('should say the budget cannot be judged when most requests have no price', () => {
    expect(budgetScopeNote(budget({ unpriced: 30, requests: 40 }), 'laptop')).toBe(
      'Spent on laptop only · Sub-agents are not counted yet · 30 requests without a price, so the amount is at least that and the hard limit can act late · cannot be judged: 30 of 40 requests have no price',
    );
  });

  it('should not claim it cannot be judged when the daemon did not count the requests', () => {
    expect(budgetScopeNote(budget({ unpriced: 3 }), 'laptop')).toBe(
      'Spent on laptop only · Sub-agents are not counted yet · 3 requests without a price, so the amount is at least that and the hard limit can act late',
    );
  });

  it('should say the hard limit can act late, and only when the amount is a floor', () => {
    expect(budgetScopeNote(budget({ partial: true }), 'laptop')).toBe(
      'Spent on laptop only · Sub-agents are not counted yet · Some older use is not counted, so the hard limit can act late',
    );
    expect(budgetScopeNote(budget({}), 'laptop')).not.toContain('late');
  });
});

describe('budgetMeterRows', () => {
  const period: NonNullable<LoginBudget['daily']> = {
    hard: 60,
    spentUsd: 12.4,
    level: 'ok' as const,
    startsAt: instantFromEpochMs(Date.parse('2026-10-30T00:00:00.000Z')),
    resetsAt: instantFromEpochMs(Date.parse('2026-10-31T00:00:00.000Z')),
  };

  it('should state the amount as it is when nothing is missing from it', () => {
    const [row] = budgetMeterRows(budget({ daily: period }));
    expect(row?.words.startsWith('$12.40 of $60.00 hard')).toBe(true);
  });

  it('should say "At least" when the amount is a floor: a partial read, or requests with no price', () => {
    expect(budgetMeterRows(budget({ daily: period, partial: true }))[0]?.words.startsWith('At least $12.40')).toBe(
      true,
    );
    expect(budgetMeterRows(budget({ daily: period, unpriced: 1 }))[0]?.words.startsWith('At least $12.40')).toBe(true);
  });
});
