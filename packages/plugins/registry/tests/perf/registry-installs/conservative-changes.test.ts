import { describe, it } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import should from 'should';
import { MAX_SCANNED, mayHoldSecret } from '../../../daemon/lib/registry-installs/conservative-changes.ts';

// The speed half of `tests/unit/registry-installs/conservative-changes.test.ts`: the secret scan stays linear on the
// largest text it will scan. The unit file runs the same shapes at a small size. Each shape is judged as a percentile of
// many scans: a p99 of 101 where a scan is quick (under ~30 ms), a p90 of 11 where it is slow (scheme marks, line breaks,
// prose take 40-60 ms each).
const BUDGET_MS = 2_000;

describe('mayHoldSecret: the scan is linear', () => {
  it.each([
    ['a prefix repeated', 'sk-'.repeat(MAX_SCANNED / 3), P99_CALLS],
    ['colons and at-signs', ':@'.repeat(MAX_SCANNED / 2), P99_CALLS],
    ['scheme marks', '://'.repeat(MAX_SCANNED / 3), P90_CALLS],
    ['scheme marks with no end', `://${'a'.repeat(MAX_SCANNED - 3)}`, P99_CALLS],
    ['line breaks', '\n'.repeat(MAX_SCANNED), P90_CALLS],
    ['plain prose', 'lorem ipsum '.repeat(MAX_SCANNED / 12), P90_CALLS],
  ])('should finish in linear time on 2 MiB of %s', (label, text, calls) => {
    const { durations } = timeCallsSync(() => mayHoldSecret(text), calls);
    console.info(`mayHoldSecret, ${label}: ${describeCalls(durations, BUDGET_MS)}`);
    should(callProblems(durations, BUDGET_MS)).deepEqual([]);
  });
});
