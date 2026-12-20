import { describe, expect, test } from 'bun:test';
import { callProblems, P90_CALLS, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { BudgetEditError, budgetInFile, withLoginBudget, withTimeZone } from '../../../cli/lib/budget.ts';
import { boundFor, HOSTILE_TEXTS } from '../../support/hostile-usage-yaml.ts';

/** A refusal that costs ~100 ms (the 128 KiB string aliased 18 000 times) is a p90 of 11 calls; every other shape a p99 of 101. */
const callsFor = (shape: string): number => (shape.includes('aliased 18 000') ? P90_CALLS : P99_CALLS);

// `fy login budget` reads a planted `usage.yaml` through the shared bounded reader, so the command finishes at once.
// The refusal's wording is tests/unit/cli/budget-bounds.test.ts; this file holds only the time, as a percentile of many calls
// on the one hostile text (a refusal that throws is timed too: it is the answer).

/** What the call threw, or undefined when it returned: the refusal is part of the timed work. */
const thrownBy = (work: () => unknown): unknown => {
  try {
    work();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('usage cli: a hostile usage.yaml is refused promptly', () => {
  for (const [shape, text] of Object.entries(HOSTILE_TEXTS)) {
    test(`usage cli budgetInFile, ${shape}`, () => {
      const hostile = text();
      const { durations, last } = timeCallsSync(() => budgetInFile(hostile, 'login-1'), callsFor(shape));
      expect(last).toBeNull();
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });

    test(`usage cli withLoginBudget, ${shape}`, () => {
      const hostile = text();
      const { durations, last } = timeCallsSync(
        () => thrownBy(() => withLoginBudget(hostile, 'login-1', undefined)),
        callsFor(shape),
      );
      expect(last).toBeInstanceOf(BudgetEditError);
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });

    test(`usage cli withTimeZone, ${shape}`, () => {
      const hostile = text();
      // a refusal is the answer; only its promptness is measured here
      const { durations } = timeCallsSync(() => thrownBy(() => withTimeZone(hostile, 'UTC')), callsFor(shape));
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });
  }
});
