import { describe, expect, it } from 'bun:test';
import { quotaNow, rowNow } from '../../../contract/index.ts';

const NOW = Date.parse('2026-12-26T20:00:00.000Z');
const HOUR = 3_600_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

describe('what a feed row says now', () => {
  it('a running window keeps its number and its age; from an hour on it counts as old', () => {
    const read = (ms: number) => quotaNow({ weeklyPercent: 41, weeklyResetAt: NOW + 48 * HOUR, readAt: ago(ms) }, NOW);
    expect(read(4 * 60_000)).toMatchObject({ weekly: { kind: 'live', usedPercent: 41 }, age: '4 min ago', old: false });
    expect(read(HOUR - 1).old).toBe(false);
    expect(read(HOUR)).toMatchObject({ age: '1 h ago', old: true });
  });

  it('a window has refilled from its very refill time on, or when it has run its length since a reading that named none', () => {
    const five = (fiveHourResetAt: number) => quotaNow({ fiveHourPercent: 96, fiveHourResetAt }, NOW).fiveHour.kind;
    expect([five(NOW + 1), five(NOW), five(NOW - 1)]).toEqual(['live', 'refilled', 'refilled']);
    const unnamed = (ms: number) => quotaNow({ fiveHourPercent: 96, readAt: ago(ms) }, NOW).fiveHour.kind;
    expect([unnamed(5 * HOUR - 1), unnamed(5 * HOUR)]).toEqual(['live', 'refilled']);
  });

  it('a limit ends with the last of the full windows, or at the time the maker named', () => {
    const limit = (row: object) => quotaNow({ atLimit: true, ...row }, NOW).atLimit;
    expect(limit({ fiveHourPercent: 100, fiveHourResetAt: NOW - 1 })).toBe(false);
    expect(limit({ fiveHourPercent: 100, fiveHourResetAt: NOW - 1, weeklyPercent: 100, weeklyResetAt: NOW + 1 })).toBe(
      true,
    );
    expect(limit({ fiveHourPercent: 100, fiveHourResetAt: NOW - 1, retryAt: NOW + 1 })).toBe(true);
    expect(limit({ fiveHourPercent: 100, fiveHourResetAt: NOW + 1, retryAt: NOW })).toBe(false);
    // Nobody says which window it was: it stands until a new reading.
    expect(limit({ fiveHourPercent: 40, fiveHourResetAt: NOW - 1 })).toBe(true);
    expect(limit({})).toBe(true);
    expect(quotaNow({ atLimit: false, fiveHourPercent: 100 }, NOW).atLimit).toBe(false);
  });

  it('nothing known is never a number, and a time no calendar has is no time', () => {
    for (const row of [{}, { fiveHourPercent: null }, { fiveHourPercent: Number.NaN }])
      expect(quotaNow(row, NOW)).toEqual({
        fiveHour: { kind: 'never-read' },
        weekly: { kind: 'never-read' },
        atLimit: false,
        old: false,
      });
    expect(quotaNow({ fiveHourPercent: 10, fiveHourResetAt: 1e300 }, NOW).fiveHour).toEqual({
      kind: 'live',
      usedPercent: 10,
    });
  });
});

describe('the same row without what is no longer true', () => {
  it('drops a refilled window with its time, keeps the other, and leaves the row it was given alone', () => {
    const row = {
      agent: 'work',
      fiveHourPercent: 100,
      fiveHourResetAt: NOW,
      weeklyPercent: 41,
      weeklyResetAt: NOW + HOUR,
      atLimit: true,
    };
    const before = structuredClone(row);
    expect(rowNow(row, NOW)).toEqual({
      agent: 'work',
      weeklyPercent: 41,
      weeklyResetAt: NOW + HOUR,
      atLimit: false,
    } as never);
    expect(rowNow({ ...row, weeklyResetAt: NOW }, NOW)).toEqual({ agent: 'work', atLimit: false } as never);
    expect(row).toEqual(before);
    expect(rowNow({ agent: 'quiet' } as never, NOW)).toEqual({ agent: 'quiet' } as never);
  });
});
