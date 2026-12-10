import { describe, expect, it } from 'bun:test';
import { mapLimit } from '../../src/map-limit.ts';

/** CORE-70: the one bounded-parallel map, so a boot over 10,000 records is neither serial nor unbounded. */
describe('mapLimit', () => {
  it('should answer the results in input order whatever order the work finishes in', async () => {
    const delays = [30, 1, 15, 0, 8];
    const out = await mapLimit(delays, 3, async (ms, at) => {
      await new Promise(resolve => setTimeout(resolve, ms));
      return `${String(at)}:${String(ms)}`;
    });
    expect(out).toEqual(['0:30', '1:1', '2:15', '3:0', '4:8']);
  });

  it('should never run more than the limit at once, and use all of it', async () => {
    let running = 0;
    let peak = 0;
    await mapLimit(
      Array.from({ length: 40 }, (_, n) => n),
      16,
      async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise(resolve => setTimeout(resolve, 2));
        running -= 1;
      },
    );
    expect(peak).toBe(16);
  });

  it('should answer an empty list without calling the work', async () => {
    let calls = 0;
    expect(await mapLimit([], 4, async () => (calls += 1))).toEqual([]);
    expect(calls).toBe(0);
  });

  it('should reject with the first failure and start nothing more after it', async () => {
    let started = 0;
    const failed = mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 2, async n => {
      started += 1;
      await new Promise(resolve => setTimeout(resolve, 1));
      if (n === 2) throw new Error('boom');
      return n;
    });
    await expect(failed).rejects.toThrow('boom');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(started).toBeLessThan(8);
  });

  it('should refuse a limit that is not a positive whole number', async () => {
    await expect(mapLimit([1], 0, async n => n)).rejects.toThrow('limit');
    await expect(mapLimit([1], 1.5, async n => n)).rejects.toThrow('limit');
  });
});
