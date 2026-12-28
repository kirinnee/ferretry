/**
 * `readPicture` looks through a drawing once: five megabytes of addresses, or of numbers, that lead nowhere are read far under a hard bound,
 * and a reader that began anew at each of them would take minutes. The answers are the unit tier's (`tests/unit/picture-bytes.test.ts`).
 */
import { describe, expect, it } from 'bun:test';
import { readPicture } from '../../src/picture-bytes.ts';
import { callProblems, describeCalls, P90_CALLS, timeCallsSync } from '../../testing/gaps.ts';
import { HOSTILE } from '../unit/picture-bytes-hostile.ts';

const BOUND_MS = 1_500;

describe('readPicture: five megabytes that lead nowhere', () => {
  it.each(HOSTILE.map(piece => [piece] as const))('are looked through once: %s', piece => {
    const drawing = new TextEncoder().encode(`<svg>${piece.repeat(Math.floor(5_000_000 / piece.length))}</svg>`);
    const { durations } = timeCallsSync(() => readPicture(drawing), P90_CALLS);
    console.info(describeCalls(durations, BOUND_MS));
    expect(callProblems(durations, BOUND_MS)).toEqual([]);
  });
});
