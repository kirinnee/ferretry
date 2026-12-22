import { expect, test } from 'bun:test';
import { readBounded } from '../../../host/lib/bounded-read.ts';

const source = (total: number): { read: (target: Uint8Array) => number; readonly asked: () => number } => {
  let left = total;
  let asked = 0;
  return {
    read: target => {
      const count = Math.min(target.length, left);
      target.fill(7, 0, count);
      left -= count;
      asked += count;
      return count;
    },
    asked: () => asked,
  };
};

test('a source of at most the limit is returned whole', () => {
  expect(readBounded(source(100).read, 100).length).toBe(100);
  expect(readBounded(source(0).read, 100).length).toBe(0);
});

test('a source larger than the limit is refused after limit + 1 bytes, never read to its end', () => {
  // Finite on purpose: a reader without the limit must fail here, not fill the machine's memory.
  const grower = source(2 * 1_048_576);
  expect(() => readBounded(grower.read, 1_048_576)).toThrow(/at most 1 MiB/u);
  expect(grower.asked()).toBe(1_048_577);
});

test('one byte over the limit is refused', () => {
  expect(() => readBounded(source(101).read, 100)).toThrow(/at most 1 MiB/u);
});
