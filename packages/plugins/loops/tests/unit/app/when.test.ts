import { describe, expect, test } from 'bun:test';
import { clockWords, dayStart, formatSpan, formatWhen, viewerZone } from '../../../app/lib/when.ts';

const PT = 'America/Los_Angeles';
const at = (iso: string): number => Date.parse(iso);

describe('the next time is shown in the viewer’s zone, never UTC', () => {
  test('17:00Z in December is 9:00 AM PST', () => {
    expect(formatWhen('2026-12-09T17:00:00.000Z', at('2026-12-09T15:00:00.000Z'), PT)).toBe('9:00 AM');
    expect(formatWhen('2026-12-09T17:00:00.000Z', at('2026-12-09T15:00:00.000Z'), PT, true)).toBe('9:00 AM PST');
  });

  test('DST: the same 9:00 AM cron is 17:00Z in winter and 16:00Z in summer, and the zone name moves PST → PDT', () => {
    // winter (before the 8 March 2026 spring-forward)
    expect(formatWhen('2026-03-06T17:00:00.000Z', at('2026-03-06T10:00:00.000Z'), PT, true)).toBe('9:00 AM PST');
    // the day after the change: 9:00 AM is now 16:00Z
    expect(formatWhen('2026-03-09T16:00:00.000Z', at('2026-03-09T10:00:00.000Z'), PT, true)).toBe('9:00 AM PDT');
    // and back in November (fall-back on 1 November 2026)
    expect(formatWhen('2026-10-30T16:00:00.000Z', at('2026-10-30T10:00:00.000Z'), PT, true)).toBe('9:00 AM PDT');
    expect(formatWhen('2026-11-02T17:00:00.000Z', at('2026-11-02T10:00:00.000Z'), PT, true)).toBe('9:00 AM PST');
  });

  test('tomorrow, yesterday and a later day say which day', () => {
    const now = at('2026-12-09T15:00:00.000Z');
    expect(formatWhen('2026-12-10T17:00:00.000Z', now, PT)).toBe('tomorrow 9:00 AM');
    expect(formatWhen('2026-12-08T17:00:00.000Z', now, PT)).toBe('yesterday 9:00 AM');
    expect(formatWhen('2026-12-14T17:00:00.000Z', now, PT)).toBe('Mon, Dec 14 9:00 AM');
  });

  test('the same instant is a different clock in another zone', () => {
    expect(formatWhen('2026-12-09T17:00:00.000Z', at('2026-12-09T15:00:00.000Z'), 'Asia/Tokyo')).toBe('2:00 AM');
  });

  test('the day is the VIEWER’s: 23:30 PST on the 9th is already the 10th in UTC and is still "today"', () => {
    const now = at('2026-12-10T07:30:00.000Z'); // 23:30 PST on 9 December
    expect(formatWhen('2026-12-10T07:45:00.000Z', now, PT)).toBe('11:45 PM');
  });
});

describe('where "today" starts', () => {
  test('midnight PST is 08:00Z in winter', () => {
    expect(dayStart(at('2026-12-09T20:00:00.000Z'), PT)).toBe('2026-12-09T08:00:00.000Z');
    // 23:30 PST is still the 9th
    expect(dayStart(at('2026-12-10T07:30:00.000Z'), PT)).toBe('2026-12-09T08:00:00.000Z');
  });

  test('midnight PDT is 07:00Z in summer', () => {
    expect(dayStart(at('2026-07-15T20:00:00.000Z'), PT)).toBe('2026-07-15T07:00:00.000Z');
  });

  test('on the day the clocks change, midnight keeps the offset it had at midnight', () => {
    // 8 March 2026: midnight is still PST (08:00Z); by afternoon it is PDT
    expect(dayStart(at('2026-03-08T22:00:00.000Z'), PT)).toBe('2026-03-08T08:00:00.000Z');
    // 1 November 2026: midnight is still PDT (07:00Z); by afternoon it is PST
    expect(dayStart(at('2026-11-01T22:00:00.000Z'), PT)).toBe('2026-11-01T07:00:00.000Z');
  });

  test('a UTC viewer starts at 00:00Z', () => {
    expect(dayStart(at('2026-12-09T20:00:00.000Z'), 'UTC')).toBe('2026-12-09T00:00:00.000Z');
  });
});

describe('spans and clocks', () => {
  test('a run took seconds, minutes, or hours and minutes', () => {
    expect(formatSpan('2026-12-09T17:00:00.000Z', '2026-12-09T17:00:45.000Z')).toBe('45 s');
    expect(formatSpan('2026-12-09T17:00:00.000Z', '2026-12-09T17:12:00.000Z')).toBe('12 min');
    expect(formatSpan('2026-12-09T17:00:00.000Z', '2026-12-09T18:05:00.000Z')).toBe('1 h 05 min');
    expect(formatSpan('2026-12-09T18:00:00.000Z', '2026-12-09T17:00:00.000Z')).toBe('0 s');
  });

  test('a cron clock in words', () => {
    expect(clockWords(0, 0)).toBe('12:00 AM');
    expect(clockWords(9, 5)).toBe('9:05 AM');
    expect(clockWords(12, 30)).toBe('12:30 PM');
    expect(clockWords(23, 0)).toBe('11:00 PM');
  });

  test('the viewer’s zone is a real zone', () => {
    expect(() => new Intl.DateTimeFormat('en', { timeZone: viewerZone() })).not.toThrow();
  });
});
