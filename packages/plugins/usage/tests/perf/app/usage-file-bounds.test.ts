import { describe, expect, test } from 'bun:test';
import { callProblems, P90_CALLS, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import {
  readMachineTimeZone,
  withLoginBudget,
  withMachineTimeZone,
} from '../../../app/features/settings/budgets-settings.tsx';
import { boundFor, HOSTILE_TEXTS } from '../../support/hostile-usage-yaml.ts';

/** A refusal that costs ~100 ms (the 128 KiB string aliased 18 000 times) is a p90 of 11 calls; every other shape a p99 of 101. */
const callsFor = (shape: string): number => (shape.includes('aliased 18 000') ? P90_CALLS : P99_CALLS);

// The budget editor reads a planted `usage.yaml` through the shared bounded reader, so the person's tab is never
// stalled. The refusal itself is tests/unit/app/usage-file-bounds.test.ts; this file holds only the time, as a percentile of
// many calls on the one hostile text.

describe('usage app: the budget editor answers a hostile usage.yaml promptly', () => {
  for (const [shape, text] of Object.entries(HOSTILE_TEXTS)) {
    test(`usage app readMachineTimeZone, ${shape}`, () => {
      const hostile = text();
      const { durations, last } = timeCallsSync(() => readMachineTimeZone(hostile), callsFor(shape));
      expect(last).toBeNull();
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });

    test(`usage app withLoginBudget, ${shape}`, () => {
      const hostile = text();
      const { durations, last } = timeCallsSync(() => withLoginBudget(hostile, 'login-1', undefined), callsFor(shape));
      expect(last).toBeNull();
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });

    test(`usage app withMachineTimeZone, ${shape}`, () => {
      const hostile = text();
      const { durations } = timeCallsSync(() => withMachineTimeZone(hostile, 'UTC'), callsFor(shape));
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });
  }
});
