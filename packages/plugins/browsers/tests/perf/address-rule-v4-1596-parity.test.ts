import { describe, expect, test } from 'bun:test';
import { callProblems, P90_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { HIDDEN_FRAGMENT, hideCredentialFragments } from '../../daemon/address-rule.ts';

/**
 * The speed half of the v4 #1596 parity cases (the correctness half is `tests/unit/address-rule-v4-1596-parity.test.ts`,
 * at a small size): the address rule stays linear on the long runs a hostile page could plant after a fragment. Each
 * case is judged as a p90 of 11 calls (each call is 40-60 ms).
 */
const BUDGET_MS = 2000;

describe('v4 #1596 parity: the address rule stays linear', () => {
  test('takes linear time on a long run of punctuation after a fragment', () => {
    const address = `#v1;${';'.repeat(200_000)}x`;
    const { durations, last } = timeCallsSync(() => hideCredentialFragments(address), P90_CALLS);
    expect(last).toBe(HIDDEN_FRAGMENT);
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });

  test('hides a long run of quote characters after a fragment in under 2 s', () => {
    const address = `#v1;'${"'".repeat(200_000)}x`;
    const { durations, last } = timeCallsSync(() => hideCredentialFragments(address), P90_CALLS);
    expect(last).toBe(HIDDEN_FRAGMENT);
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });

  test('hides many short quote-bearing words after a fragment in under 2 s', () => {
    const address = `#v1;${";x'y ".repeat(40_000)}`;
    const { durations, last } = timeCallsSync(() => hideCredentialFragments(address), P90_CALLS);
    expect(last).toContain(HIDDEN_FRAGMENT);
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });
});
