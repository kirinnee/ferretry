import { expect, test } from 'bun:test';
import { usageReadDue } from '../../../daemon/lib/jobs/read-due.ts';

test('successful cadence tolerates jitter, exact failure and watcher floors do not', () => {
  expect(usageReadDue(undefined, 0, 15_000, true)).toBe(true);
  expect(usageReadDue(1, 0, 15_000, false)).toBe(true);
  expect(usageReadDue(0, 13_999, 15_000, true)).toBe(false);
  expect(usageReadDue(0, 14_000, 15_000, true)).toBe(true);
  expect(usageReadDue(0, 14_950, 15_000, true)).toBe(true);
  expect(usageReadDue(0, 29_999, 30_000, false)).toBe(false);
  expect(usageReadDue(0, 30_000, 30_000, false)).toBe(true);
  expect(usageReadDue(0, 59_999, 60_000, false)).toBe(false);
  expect(usageReadDue(0, 60_000, 60_000, false)).toBe(true);
});
