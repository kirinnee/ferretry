import { describe, expect, it } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { quotaMeaning, quotaWords, readAge } from '../../../contract/quota-meaning.ts';

/** One stored number, one meaning: the four cases of the one function, and the case that gave five answers before. */
const NOW = Date.parse('2026-12-30T17:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => instantFromEpochMs(ms);

describe('how old a reading is', () => {
  it('is always said, in the unit that fits', () => {
    expect(readAge(iso(NOW - 10_000), NOW)).toBe('just now');
    expect(readAge(iso(NOW - 4 * 60_000), NOW)).toBe('4 min ago');
    expect(readAge(iso(NOW - 9 * HOUR), NOW)).toBe('9 h ago');
    expect(readAge(iso(NOW - 24 * HOUR), NOW)).toBe('1 day ago');
    expect(readAge(NOW - 72 * HOUR, NOW)).toBe('3 days ago');
    expect(readAge(iso(NOW + HOUR), NOW)).toBe('just now');
    expect(readAge(undefined, NOW)).toBeUndefined();
    expect(readAge('not a time', NOW)).toBeUndefined();
  });
});

describe('what one window means now', () => {
  const read = iso(NOW - 9 * HOUR);

  it('a number whose window still runs is live, with its age', () => {
    const meaning = quotaMeaning({ usedPercent: 17.6, resetsAt: iso(NOW + HOUR) }, read, NOW, 'weekly');
    expect(meaning).toEqual({ kind: 'live', usedPercent: 18, resetsAt: NOW + HOUR, age: '9 h ago' });
    expect(quotaWords(meaning, NOW)).toBe('18% used, read 9 h ago');
  });

  it('a number with no reset time is believed for as long as its window runs, and no longer', () => {
    const named = (name: 'fiveHour' | 'weekly', hours: number) =>
      quotaMeaning({ usedPercent: 40 }, iso(NOW - hours * HOUR), NOW, name);
    expect(named('fiveHour', 4)).toMatchObject({ kind: 'live', usedPercent: 40 });
    expect(named('fiveHour', 6)).toEqual({ kind: 'refilled', resetsAt: NOW - HOUR });
    expect(named('weekly', 6 * 24)).toMatchObject({ kind: 'live' });
    expect(named('weekly', 8 * 24)).toEqual({ kind: 'refilled', resetsAt: NOW - 24 * HOUR });
  });

  it('a number with no reset time is live, and one with no read time says so instead of claiming to be fresh', () => {
    expect(quotaWords(quotaMeaning({ usedPercent: 40 }, read, NOW, 'weekly'), NOW)).toBe('40% used, read 9 h ago');
    expect(quotaWords(quotaMeaning({ usedPercent: 40 }, undefined, NOW, 'weekly'), NOW)).toBe(
      '40% used, read time not known',
    );
    expect(quotaMeaning({ usedPercent: 140 }, read, NOW, 'weekly')).toMatchObject({ usedPercent: 100 });
  });

  it('96% read 9 h ago whose window has since reset is never 96% used and never 100% left', () => {
    const meaning = quotaMeaning({ usedPercent: 96, resetsAt: iso(NOW - HOUR) }, read, NOW, 'weekly');
    expect(meaning).toEqual({ kind: 'refilled', resetsAt: NOW - HOUR });
    const words = quotaWords(meaning, NOW, 'UTC');
    expect(words).toBe('refilled at 4:00 PM, not read since');
    expect(words).not.toContain('96');
    expect(
      quotaWords(quotaMeaning({ usedPercent: 96, resetsAt: iso(NOW - 30 * HOUR) }, read, NOW, 'weekly'), NOW, 'UTC'),
    ).toBe('refilled at Tue 11:00 AM, not read since');
    // Past six days back a weekday would read like last week's: the date is said.
    expect(
      quotaWords(
        quotaMeaning({ usedPercent: 96, resetsAt: iso(NOW - 21 * 24 * HOUR) }, read, NOW, 'weekly'),
        NOW,
        'UTC',
      ),
    ).toBe('refilled at Dec 9, 5:00 PM, not read since');
  });

  it('nothing ever read and a read with no number are two things', () => {
    expect(quotaMeaning({}, undefined, NOW, 'weekly')).toEqual({ kind: 'never-read' });
    expect(quotaWords(quotaMeaning({}, undefined, NOW, 'weekly'), NOW)).toBe('never read');
    expect(quotaMeaning({}, read, NOW, 'weekly')).toEqual({ kind: 'no-number', age: '9 h ago' });
    expect(quotaWords(quotaMeaning({}, read, NOW, 'weekly'), NOW)).toBe('read 9 h ago, no number');
  });
});
