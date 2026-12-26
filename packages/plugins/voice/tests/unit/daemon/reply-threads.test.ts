import { describe, expect, test } from 'bun:test';
import { replyNativeThreads } from '../../../daemon/lib/reply/catalog.ts';

describe('native reply CPU budget', () => {
  test('uses eight threads on this 32-core machine and scales down on smaller machines', () => {
    // 2026-12-25: three threads from 4 processors and four from 8 (a 4-processor ARM computer made a sentence only just as fast as
    // it is spoken with two); 2 and 3 processors and the quarter of a big machine are as before.
    expect([1, 2, 3, 4, 8, 12, 16, 24, 32, 64, 128].map(replyNativeThreads)).toEqual([1, 1, 2, 3, 4, 4, 4, 6, 8, 8, 8]);
    expect([5, 6, 7].map(replyNativeThreads)).toEqual([3, 3, 3]);
  });

  test('never takes the last CPU and caps large machines at eight', () => {
    for (let cores = 1; cores <= 256; cores++) {
      const threads = replyNativeThreads(cores);
      expect(Number.isInteger(threads)).toBe(true);
      expect(threads).toBeGreaterThanOrEqual(1);
      expect(threads).toBeLessThanOrEqual(Math.max(1, cores - 1));
      expect(threads).toBeLessThanOrEqual(8);
    }
  });
});
