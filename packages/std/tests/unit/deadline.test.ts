import { describe, expect, it } from 'bun:test';
import { deadlineIn, raceDeadline } from '../../src/deadline.ts';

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
