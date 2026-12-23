import { describe, expect, it } from 'bun:test';
import type { MachineOutcome } from '../../../app/features/analytics/analytics-fanout.ts';
import type { MachineWindowRead } from '../../../app/features/analytics/analytics-overview-load.ts';
import {
  applyRefresh,
  EMPTY_LOADED,
  type Loaded,
  OVERVIEW_REFRESH_MS,
  periodIncludesToday,
  refreshDelay,
  updatedWords,
} from '../../../app/features/analytics/overview-refresh.ts';

const MACHINE = { connection: { daemonId: 'd1' } as never, name: 'studio' };
const answered = (rows: number): MachineOutcome<MachineWindowRead> => ({
  machine: MACHINE,
  status: 'answered',
  value: { rows: Array.from({ length: rows }, () => ({}) as never), partial: [] },
});
const failed: MachineOutcome<MachineWindowRead> = { machine: MACHINE, status: 'failed', error: 'timed out' };
const T = (hour: number, minute: number): number => Date.UTC(2026, 11, 22, hour, minute, 0);
const loaded = (patch: Partial<Loaded> = {}): Loaded => ({
  days: ['2026-12-21', '2026-12-22'],
  reads: [answered(1)],
  at: T(11, 42),
  staleSince: undefined,
  ...patch,
});

describe('the Insights refresh', () => {
  it('reads every 60 seconds: one whole read of 30 days on 500 sessions is over 300 KB', () => {
    expect(OVERVIEW_REFRESH_MS).toBe(60_000);
  });

  it("knows whether a period ends today, in the reader's own zone", () => {
    const now = new Date(Date.UTC(2026, 11, 22, 3, 0, 0));
    // 03:00 UTC on the 22nd is still the 21st in Los Angeles.
    expect(periodIncludesToday(['2026-12-21', '2026-12-22'], now, 'UTC')).toBe(true);
    expect(periodIncludesToday(['2026-12-20', '2026-12-21'], now, 'UTC')).toBe(false);
    expect(periodIncludesToday(['2026-12-20', '2026-12-21'], now, 'America/Los_Angeles')).toBe(true);
    expect(periodIncludesToday([], now)).toBe(false);
  });

  it('replaces what is on screen, whole, only when every machine answered', () => {
    const next = applyRefresh(loaded({ staleSince: T(11, 0) }), ['2026-12-22'], [answered(5)], T(11, 43));
    expect(next.reads).toHaveLength(1);
    expect(next.days).toEqual(['2026-12-22']);
    expect(next.at).toBe(T(11, 43));
    expect(next.staleSince).toBeUndefined();
  });

  it('keeps the old numbers when a machine did not answer, and says since when they are old, from the first failure on', () => {
    const before = loaded();
    const once = applyRefresh(before, ['2026-12-22'], [answered(5), failed], T(11, 43));
    expect(once.reads).toBe(before.reads);
    expect(once.days).toBe(before.days);
    expect(once.at).toBe(T(11, 42));
    expect(once.staleSince).toBe(T(11, 42));
    const twice = applyRefresh(once, ['2026-12-22'], [failed], T(11, 44));
    expect(twice.staleSince).toBe(T(11, 42));
  });

  it('does nothing before the first read has finished', () => {
    expect(applyRefresh(EMPTY_LOADED, ['2026-12-22'], [answered(1)], T(11, 43))).toBe(EMPTY_LOADED);
  });

  it('waits what is left of the period since the last complete read, never less than nothing', () => {
    expect(refreshDelay(undefined, T(11, 42))).toBe(60_000);
    expect(refreshDelay(T(11, 42), T(11, 42) + 12_000)).toBe(48_000);
    expect(refreshDelay(T(11, 42), T(11, 42) + 90_000)).toBe(0);
    expect(refreshDelay(T(11, 42), T(11, 42) + 10_000, 30_000)).toBe(20_000);
  });

  it('says when it was updated, or since when it is old', () => {
    expect(updatedWords({ at: undefined, staleSince: undefined }, 'UTC')).toBeUndefined();
    expect(updatedWords(loaded(), 'UTC')).toBe('Updated 11:42 AM');
    expect(updatedWords(loaded({ staleSince: T(11, 42) }), 'UTC')).toBe(
      'Not updated since 11:42 AM: the last read failed, so these are the numbers from then.',
    );
  });
});
