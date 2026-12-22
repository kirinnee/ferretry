import { describe, expect, it } from 'bun:test';
import type { LoginBudget } from '../../../contract/index.ts';
import { budgetScopeNote, budgetZoneWords } from '../../../app/lib/budget-model.ts';

const budget = (over: Partial<LoginBudget>): LoginBudget => ({
  timeZone: 'Asia/Singapore',
  timeZoneSet: true,
  level: 'ok',
  unpriced: 0,
  measured: true,
  ...over,
});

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
    expect(budgetZoneWords(budget({ timeZoneSet: true }), 'Europe/London', 'Asia/Singapore')).toBe(
      'Days reset at midnight, weeks on Monday, in Asia/Singapore (written in usage.yaml).',
    );
  });

  it('should say the zone usage.yaml names even for a login with no budget yet', () => {
    expect(budgetZoneWords(undefined, 'Europe/London', 'Asia/Tokyo')).toBe(
      'Days reset at midnight, weeks on Monday, in Asia/Tokyo (written in usage.yaml).',
    );
  });

  it('should not name a zone the file no longer names (the measurement still carries it)', () => {
    expect(budgetZoneWords(budget({ timeZoneSet: true }), 'Europe/London')).toContain('this machine’s own zone');
    expect(budgetZoneWords(budget({ timeZoneSet: true }), 'Europe/London')).not.toContain('Asia/Singapore');
  });

  it('should say it is the machine’s own zone, and what saving here would write, when the file sets none', () => {
    expect(budgetZoneWords(budget({ timeZoneSet: false }), 'Europe/London')).toMatch(
      /^Days reset at midnight, weeks on Monday, in Asia\/Singapore — this machine’s own zone\. Saving here writes yours \((?:GMT|BST|GMT\+1), Europe\/London\)\.$/u,
    );
  });
});

describe('budgetScopeNote', () => {
  it('should name this machine only, and nothing more when every request had a price', () => {
    expect(budgetScopeNote(budget({ unpriced: 0, requests: 40 }), 'laptop')).toBe('Spent on laptop only');
  });

  it('should count the requests without a price while most still have one', () => {
    expect(budgetScopeNote(budget({ unpriced: 2, requests: 40 }), 'laptop')).toBe(
      'Spent on laptop only · 2 requests without a price',
    );
  });

  it('should say the budget cannot be judged when most requests have no price', () => {
    expect(budgetScopeNote(budget({ unpriced: 30, requests: 40 }), 'laptop')).toBe(
      'Spent on laptop only · 30 requests without a price · cannot be judged: 30 of 40 requests have no price',
    );
  });

  it('should not claim it cannot be judged when the daemon did not count the requests', () => {
    expect(budgetScopeNote(budget({ unpriced: 3 }), 'laptop')).toBe(
      'Spent on laptop only · 3 requests without a price',
    );
  });
});
