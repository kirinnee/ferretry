/**
 * `rawTextSecretLine` is linear: each hostile line of 256 KiB is scanned in under a hard bound per call, far above one
 * linear pass (R6 critical: the line pattern it replaced backtracked cubically on blanks). The answers are the unit
 * tier's (`tests/unit/raw-secrets.test.ts`), at a small size. Each line is scanned 101 times and judged by its p99.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { rawTextSecretLine } from '../../src/credential-words/index.ts';
import { callProblems, describeCalls, P99_CALLS, timeCallsSync } from '../../testing/gaps.ts';
import { FULL_KIB, hostileLines } from '../unit/raw-secrets-hostile.ts';

const BOUND_MS = 1500;

describe('rawTextSecretLine — a hostile line is scanned within a bound', () => {
  it.each(hostileLines(FULL_KIB))('should scan %s in under 1500 ms (R6 critical)', (_label, text) => {
    // Act
    const { durations } = timeCallsSync(() => rawTextSecretLine(text), P99_CALLS);

    // Assert
    console.info(describeCalls(durations, BOUND_MS));
    should(callProblems(durations, BOUND_MS)).deepEqual([]);
  });
});
