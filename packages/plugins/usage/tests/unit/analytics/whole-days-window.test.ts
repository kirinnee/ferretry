import { describe, expect, test } from 'bun:test';
import { AnalyticsQueryError, type AnalyticsRawSession } from '../../../contract/index.ts';
import { queryAnalyticsRecords, startedWithin, wholeDaysWindow } from '../../../daemon/lib/analytics/results.ts';
import { storedSession } from '../../support/analytics-fixtures.ts';

const at = (createdAt: string | null): AnalyticsRawSession => ({
  ...storedSession().raw,
  id: `at-${createdAt}`,
  createdAt,
});

/** The instants around each midnight of a few zones, a daylight-saving change and the year's edge included. */
const AROUND = [
  '2026-11-01T06:59:59.000Z',
  '2026-11-01T07:00:00.000Z',
  '2026-11-02T07:59:59.000Z',
  '2026-11-02T08:00:00.000Z',
  '2026-11-01T15:59:59.000Z',
  '2026-11-01T16:00:00.000Z',
  '2026-11-02T15:59:59.000Z',
  '2026-11-02T16:00:00.000Z',
  '2026-10-31T23:59:59.000Z',
  '2026-11-01T00:00:00.000Z',
  '2026-11-02T00:00:00.000Z',
];

describe('the days of a period', () => {
  test.each(['UTC', 'Asia/Singapore', 'America/Los_Angeles', undefined])(
    'hold exactly the sessions the overview’s range counts on %s’s clock, around a clock change too',
    zone => {
      const rows = AROUND.map(at);
      const index = {
        schemaVersion: 1,
        sessions: rows.length,
        tokenSessions: 0,
        transcriptSources: 0,
        indexedTranscriptSources: 0,
        pendingTranscriptSources: 0,
        sourceErrors: 0,
        refreshing: false,
      };
      const overview = queryAnalyticsRecords(rows, '{} [2026-11-01..2026-11-01]', {
        index,
        now: '2026-12-01T00:00:00.000Z',
        ...(zone === undefined ? {} : { timeZone: zone }),
      });
      const counted = overview.kind === 'raw' ? overview.results.map(row => row.id).sort() : [];

      const window = wholeDaysWindow('2026-11-01', '2026-11-01', zone);

      expect(
        rows
          .filter(row => startedWithin(row, window))
          .map(row => row.id)
          .sort(),
      ).toEqual(counted);
    },
  );

  test('a day that has 25 hours is one day, and a session with no start belongs to no period', () => {
    const window = wholeDaysWindow('2026-11-01', '2026-11-01', 'America/Los_Angeles');

    expect(window.to - window.from).toBe(25 * 3_600_000);
    expect(startedWithin(at(null), window)).toBe(false);
  });

  test.each([
    ['a reversed range', '2026-12-02', '2026-12-01'],
    ['a day that is not a date', '2026-02-30', '2026-03-01'],
    ['text that is not a day', '2026-12-01 ', '2026-12-02'],
    ['a query smuggled in a day', '2026-12-01]{id="x"}[2026-12-01', '2026-12-02'],
  ])('refuses %s as a query error', (_name, from, to) => {
    expect(() => wholeDaysWindow(from, to, 'UTC')).toThrow(AnalyticsQueryError);
  });
});
