import { expect, test } from 'bun:test';
import { isInsightsZone, zonedDay, zonedMidnight, zonedWeek } from '../../daemon/lib/insights/zone.ts';

const midnight = (date: string, zone: string): string => new Date(zonedMidnight(Date.parse(date), zone)).toISOString();

test('a day starts at the first instant of its date, where the clock skips midnight too', () => {
  expect(midnight('2026-12-16', 'Asia/Kathmandu')).toBe('2026-12-15T18:15:00.000Z');
  expect(midnight('2026-03-08', 'America/Los_Angeles')).toBe('2026-03-08T08:00:00.000Z');
  expect(midnight('2026-03-09', 'America/Los_Angeles')).toBe('2026-03-09T07:00:00.000Z');
  // Santiago goes from 23:59 straight to 01:00.
  expect(midnight('2026-09-06', 'America/Santiago')).toBe('2026-09-06T04:00:00.000Z');
  // Apia had no 30 December 2011.
  expect(midnight('2011-12-30', 'Pacific/Apia')).toBe(midnight('2011-12-31', 'Pacific/Apia'));
});

test('a week starts on the zone’s own Monday', () => {
  const at = '2026-12-14T02:00:00.000Z';
  expect([zonedDay(at, 'UTC'), zonedWeek(at, 'UTC')]).toEqual(['2026-12-14', '2026-12-14']);
  expect([zonedDay(at, 'America/Los_Angeles'), zonedWeek(at, 'America/Los_Angeles')]).toEqual([
    '2026-12-13',
    '2026-12-07',
  ]);
  expect([zonedDay('never', 'UTC'), zonedWeek('never', 'UTC')]).toEqual([null, null]);
});

test('only a full zone name is a zone', () => {
  for (const zone of ['UTC', 'Asia/Calcutta', 'Asia/Kolkata']) expect(isInsightsZone(zone)).toBe(true);
  for (const zone of ['EST', '+08:00', ' Asia/Tokyo', 'Mars/Olympus', '']) expect(isInsightsZone(zone)).toBe(false);
});
