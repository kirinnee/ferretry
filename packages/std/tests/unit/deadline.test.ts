import { describe, expect, it } from 'bun:test';
import { deadlineIn, deadlineShare, raceDeadline } from '../../src/deadline.ts';

describe('deadlineIn', () => {
  it('should say what is left of the budget, rounded up, never below zero', () => {
    // Arrange
    let now = 1_000;
    const deadline = deadlineIn(50, () => now);

    // Act + Assert
    expect(deadline.remainingMs()).toBe(50);
    now = 1_020.4;
    expect(deadline.remainingMs()).toBe(30);
    now = 1_500;
    expect(deadline.remainingMs()).toBe(0);
  });

  it('should run on the monotonic clock by default', () => {
    expect(deadlineIn(10_000).remainingMs()).toBeGreaterThan(0);
  });
});

describe('raceDeadline', () => {
  const never = new Promise<string>(() => undefined);

  it('should answer the work when it finishes inside the budget', async () => {
    expect(await raceDeadline(Promise.resolve('done'), deadlineIn(1_000), 'late')).toBe('done');
  });

  it('should answer `late` when the budget runs out first, without waiting for the work', async () => {
    expect(await raceDeadline(never, deadlineIn(5), 'late')).toBe('late');
  });

  it('should answer `late` at once for a budget already spent', async () => {
    expect(await raceDeadline(never, { remainingMs: () => 0 }, 'late')).toBe('late');
  });

  it('should pass on what the work rejects with', async () => {
    await expect(raceDeadline(Promise.reject(new Error('boom')), deadlineIn(1_000), 'late')).rejects.toThrow('boom');
  });
});

describe('deadlineShare', () => {
  it('should give a fraction of what is left, and never more than the parent has', () => {
    // Arrange
    let now = 0;
    const parent = deadlineIn(100, () => now);
    const share = deadlineShare(parent, 0.25, () => now);

    // Act + Assert
    expect(share.remainingMs()).toBe(25);
    now = 10;
    expect(share.remainingMs()).toBe(15);
    now = 30;
    expect(share.remainingMs()).toBe(0);
    const spent = deadlineShare({ remainingMs: () => 0 }, 0.5, () => now);
    expect(spent.remainingMs()).toBe(0);
    const outlived = deadlineShare({ remainingMs: () => 5 }, 1, () => now);
    now = 31;
    expect(outlived.remainingMs()).toBeLessThanOrEqual(5);
  });

  it('should run on the monotonic clock by default', () => {
    expect(deadlineShare(deadlineIn(10_000), 0.5).remainingMs()).toBeGreaterThan(0);
  });
});
