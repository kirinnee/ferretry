import { describe, expect, test } from 'bun:test';
import { replyNativeThreads } from '../../../daemon/lib/reply/catalog.ts';

describe('native reply CPU budget', () => {
  test('uses four threads from eight processors on, and fewer on smaller machines', () => {
    // 2026-12-25: three threads from 4 processors and four from 8 (a 4-processor ARM computer made a sentence only just as fast as
    // it is spoken with two); 2 and 3 processors are as before. 2026-12-29: never more than the four processors voice may use.
    const arm = [1, 2, 3, 4, 8, 12, 16, 24, 32, 64, 128].map(cores => replyNativeThreads(cores, 'arm64'));
    expect(arm).toEqual([1, 1, 2, 3, 4, 4, 4, 4, 4, 4, 4]);
    expect([5, 6, 7].map(cores => replyNativeThreads(cores, 'arm64'))).toEqual([3, 3, 3]);
  });

  test('two processors of an Intel or AMD computer are mostly one core: two threads from four of them, and from eight as everywhere', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 16, 32].map(cores => replyNativeThreads(cores, 'x64'))).toEqual([
      1, 1, 2, 2, 2, 2, 2, 4, 4, 4,
    ]);
  });

  test('never takes the last CPU, and never more than the four voice may use', () => {
    for (let cores = 1; cores <= 256; cores++) {
      const threads = replyNativeThreads(cores, cores % 2 === 0 ? 'x64' : 'arm64');
      expect(Number.isInteger(threads)).toBe(true);
      expect(threads).toBeGreaterThanOrEqual(1);
      expect(threads).toBeLessThanOrEqual(Math.max(1, cores - 1));
      expect(threads).toBeLessThanOrEqual(4);
    }
  });
});
