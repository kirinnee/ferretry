import { expect, test } from 'bun:test';
import { interleavedBest } from '@ferretry/std/testing/linear-time';
import { isPointerStep } from '../../../daemon/lib/topics/pointer-step.ts';

test('a step that is a long row of signs or of leading words is read in a moment', () => {
  for (const part of [':', ',', ': ', ' ', 'open:', 'go, ', '^A1', '^A1 ', 'the', '::,,'])
    for (const [before, after] of [
      ['Open ', 'x'],
      ['', 'approve ^A12'],
      ['Open ^A12', ''],
    ] as const) {
      const step = (length: number) => `${before}${part.repeat(length / part.length)}${after}`;
      const { large } = interleavedBest(
        () => isPointerStep(step(20_000)),
        () => isPointerStep(step(5_000)),
        { rounds: 3 },
      );
      expect([before, part, large < 250]).toEqual([before, part, true]);
    }
});
