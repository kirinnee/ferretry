import { expect, test } from 'bun:test';
import { readBounded, readGrown } from '../../../host/lib/bounded-read.ts';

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

// ITEM 5: a process fact is read into a small buffer that grows, not into 1 MiB per file.
const asyncSource = (total: number) => {
  let left = total;
  const offered: number[] = [];
  return {
    offered,
    read: async (target: Uint8Array): Promise<number> => {
      offered.push(target.length);
      const count = Math.min(target.length, left);
      target.fill(7, 0, count);
      left -= count;
      return count;
    },
  };
};

test('a small source is read with one small buffer, never a megabyte', async () => {
  const small = asyncSource(300);
  expect((await readGrown(small.read, 1_048_576))?.length).toBe(300);
  expect(Math.max(...small.offered)).toBeLessThanOrEqual(4096);
});

test('a larger source grows the buffer, and what it returns is exactly what was read', async () => {
  const medium = asyncSource(100_000);
  const bytes = await readGrown(medium.read, 1_048_576);
  expect(bytes?.length).toBe(100_000);
  expect(bytes?.every(byte => byte === 7)).toBe(true);
  expect(Math.max(...medium.offered)).toBeLessThanOrEqual(131_072);
});

test('exactly the limit is returned whole; one byte more is refused', async () => {
  expect((await readGrown(asyncSource(1000).read, 1000))?.length).toBe(1000);
  expect(await readGrown(asyncSource(1001).read, 1000)).toBeUndefined();
  expect((await readGrown(asyncSource(0).read, 1000))?.length).toBe(0);
});

test('a source that never ends is refused after limit + 1 bytes, never read further', async () => {
  let delivered = 0;
  const endless = async (target: Uint8Array): Promise<number> => {
    // Finite on purpose: a reader without the limit must fail here, not fill the machine's memory.
    if (delivered > 3_000_000) throw new Error('read past the limit');
    delivered += target.length;
    return target.length;
  };
  expect(await readGrown(endless, 1_048_576)).toBeUndefined();
  expect(delivered).toBe(1_048_577);
});
