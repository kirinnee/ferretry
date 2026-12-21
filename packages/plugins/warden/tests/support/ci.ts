import type { CiCheckTiming, CiStatus } from '@ferretry/plugin-pulls/contract';

/** One check's newest run as `ciRuns` answers it, with the fields a test does not care about filled in. */
export const check = (name: string, status: CiStatus, more: Partial<CiCheckTiming> = {}): CiCheckTiming => ({
  name,
  runId: 1,
  attempt: 1,
  status,
  createdAt: '2026-12-21T00:00:00.000Z',
  queuedMs: 0,
  runMs: 0,
  ...more,
});
