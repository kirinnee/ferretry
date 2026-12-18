/** THE FERRET-TAIL RIG'S ARITHMETIC: percentiles, CPU rates and the 200-send ledger. */
import { describe, expect, test } from 'bun:test';
import {
  accountSends,
  cpuRate,
  describeAccount,
  percentile,
  type Outcome,
} from '../../../realworld/bad-network/ferret-tail/stats.ts';

describe('percentile', () => {
  test('takes the nearest rank, and is NaN for nothing', () => {
    // Arrange
    const samples = [5, 1, 4, 2, 3, 100, 6, 7, 8, 9];
    // Act / Assert
    expect(percentile(samples, 95)).toBe(100);
    expect(percentile(samples, 50)).toBe(5);
    expect(percentile(samples, 0)).toBe(1);
    expect(percentile([], 95)).toBeNaN();
  });
});

describe('cpuRate', () => {
  test('is ms per second with the idle rate taken off, never below zero', () => {
    expect(cpuRate(400, 20_000)).toBe(20);
    expect(cpuRate(400, 20_000, 5)).toBe(15);
    expect(cpuRate(10, 20_000, 5)).toBe(0);
  });
});

describe('accountSends', () => {
  const outcomes = new Map<string, Outcome>([
    ['T1', 'accepted'],
    ['T2', 'accepted'],
    ['T3', 'accepted'],
    ['T4', 'unconfirmed'],
    ['T5', 'refused'],
  ]);

  test('counts a token twice in the transcript as a duplicate, an accepted one absent as lost', () => {
    // Arrange: T1 once, T2 twice, T3 never, T4 landed although nobody confirmed it, T5 refused
    const transcript = 'T1 x T2 y T2 z T4';
    // Act
    const account = accountSends(outcomes, transcript);
    // Assert
    expect(account).toEqual({ sent: 5, duplicates: 1, lost: 1, unconfirmed: 1, refused: 1 });
    expect(describeAccount(account)).toBe('5 sent: 1 duplicates, 1 lost, 1 unconfirmed, 1 refused');
  });

  test('doubt is unconfirmed, never lost', () => {
    // Arrange / Act
    const account = accountSends(new Map<string, Outcome>([['Q', 'unconfirmed']]), '');
    // Assert
    expect(account.lost).toBe(0);
    expect(account.unconfirmed).toBe(1);
  });
});

describe('accountSends whole-word counting', () => {
  test('a token is not found inside a longer one (T1 inside T10)', () => {
    // Arrange
    const outcomes = new Map<string, Outcome>([
      ['FT-1', 'accepted'],
      ['FT-10', 'accepted'],
    ]);
    // Act
    const account = accountSends(outcomes, 'FT-10 once');
    // Assert
    expect(account.duplicates).toBe(0);
    expect(account.lost).toBe(1);
  });
});
