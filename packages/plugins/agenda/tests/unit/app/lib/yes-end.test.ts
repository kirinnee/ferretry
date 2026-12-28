import { describe, expect, it } from 'bun:test';
import { dayEndMark, GH_FOR_HOUR, GH_FOR_TODAY, GH_LEAVE_QUESTION_KEY } from '@ferretry/core-asks/contract/v2';
import { yesWords } from '../../../../app/lib/yes-end.ts';

const LA = { timeZone: 'America/Los_Angeles', locale: 'en-US' };
const TOKYO = { timeZone: 'Asia/Tokyo', locale: 'en-US' };
const NOW = Date.parse('2026-12-27T20:00:00Z');
/** A question of a computer whose next midnight is this one. */
const from = (midnight: string) => ({
  raiser: 'git-accounts',
  raiseKey: `${GH_LEAVE_QUESTION_KEY}ab12:${dayEndMark(Date.parse(midnight))}c:1`,
});
const UTC = from('2026-12-28T00:00:00Z');
const today = { label: GH_FOR_TODAY, description: 'The same, until midnight on its computer.' };

describe('the end of a yes that lasts, on the clock of the device that reads it', () => {
  it('in the computer’s own zone today ends at midnight, and no clock stands there', () => {
    expect(yesWords(from('2026-12-28T08:00:00Z'), today, NOW, LA)).toBe('The same, until midnight.');
  });

  it('a computer in UTC read in Los Angeles: the afternoon of today, and once that is over, of tomorrow', () => {
    expect(yesWords(UTC, today, NOW, LA)).toBe('The same, until 4:00 PM, midnight on its computer.');
    expect(yesWords(UTC, today, Date.parse('2026-12-28T01:00:00Z'), LA)).toBe(
      'The same, until 4:00 PM tomorrow, midnight on its computer.',
    );
  });

  it('a computer in UTC read in Tokyo: the morning', () => {
    expect(yesWords(UTC, today, NOW, TOKYO)).toBe('The same, until 9:00 AM, midnight on its computer.');
  });

  it('the hour is the reader’s, before what it opens; every other answer keeps its words', () => {
    const hour = { label: GH_FOR_HOUR, description: 'And later.' };
    expect(yesWords(UTC, hour, NOW, LA)).toBe('Until 1:00 PM. And later.');
    expect(yesWords(UTC, { label: GH_FOR_HOUR }, NOW, TOKYO)).toBe('Until 6:00 AM.');
    expect(yesWords(UTC, { label: 'No' }, NOW, LA)).toBeUndefined();
    // A question of before says no day's end: the computer's own words stay.
    expect(yesWords({ ...UTC, raiseKey: `${GH_LEAVE_QUESTION_KEY}ab12:c:1` }, today, NOW, LA)).toBe(today.description);
  });
});
