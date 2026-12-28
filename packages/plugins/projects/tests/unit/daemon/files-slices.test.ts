import { describe, expect, test } from 'bun:test';
import { inSlices, sortedInSlices } from '../../../daemon/features/files/slices.ts';

const counting = () => {
  const turns = { count: 0 };
  const breathe = async (): Promise<void> => {
    turns.count += 1;
  };
  return { turns, breathe };
};

describe('work on a long list, in slices', () => {
  test('every place is worked on once, in order, with a turn between two slices and none for a short list', async () => {
    for (const [count, turns] of [
      [0, 0],
      [3, 0],
      [4, 1],
      [7, 2],
    ] as const) {
      const seen: number[] = [];
      const { turns: given, breathe } = counting();
      await inSlices(count, 3, breathe, (from, to) => {
        expect(to - from).toBeLessThanOrEqual(3);
        for (let at = from; at < to; at += 1) seen.push(at);
      });
      expect(seen).toEqual(Array.from({ length: count }, (_, at) => at));
      expect(given.count).toBe(turns);
    }
  });

  test('sorting gives exactly what one sort gives, equal rows in their old places, whatever the length', async () => {
    const order = (left: { key: number }, right: { key: number }) => left.key - right.key;
    for (const length of [0, 1, 3, 4, 5, 8, 9, 31, 100]) {
      const rows = Array.from({ length }, (_, at) => ({ key: (at * 7) % 11, at }));
      const before = [...rows];
      const { turns, breathe } = counting();

      expect(await sortedInSlices(rows, 4, breathe, order)).toEqual([...rows].sort(order));
      expect(rows).toEqual(before);
      if (length > 4) expect(turns.count).toBeGreaterThan(0);
    }
  });
});
