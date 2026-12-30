import { expect, test } from 'bun:test';
import { type ReadOn, readOn } from '../../../app/lib/read-on.ts';

const answer = (at: number, usdMicros: number, status: 'read' | 'partial' = 'partial') => ({
  status,
  computedAt: String(at),
  spend: { usdMicros, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
  ferrets: [],
});

test('a read goes on at once while it brings more, waits longer while it does not, and ends when all is read', () => {
  const waits: (number | undefined)[] = [];
  let last: ReadOn | undefined;
  for (const [at, usd] of [
    [1, 5],
    [2, 6],
    [3, 6],
    [3, 6],
    [4, 6],
    [5, 6],
    [6, 6],
    [7, 6],
    [8, 6],
    [9, 7],
  ] as const) {
    last = readOn(last, answer(at, usd));
    waits.push(last?.waitMs);
  }
  expect(waits).toEqual([2_000, 2_000, 4_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 2_000]);
  expect(readOn(last, answer(10, 7, 'read'))).toBeUndefined();
});
