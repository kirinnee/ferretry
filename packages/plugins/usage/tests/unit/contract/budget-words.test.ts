import { describe, expect, it } from 'bun:test';
import { budgetAmountWords, budgetCannotBeJudged, budgetIsFloor } from '../../../contract/index.ts';

describe('budgetCannotBeJudged', () => {
  it('should say nothing when no request was counted', () => {
    expect(budgetCannotBeJudged(0, 0)).toBeUndefined();
  });

  it('should say nothing while the priced requests are at least half', () => {
    expect(budgetCannotBeJudged(1, 2)).toBeUndefined();
    expect(budgetCannotBeJudged(0, 9)).toBeUndefined();
  });

  it('should say how many of how many have no price once more than half have none', () => {
    expect(budgetCannotBeJudged(2, 3)).toBe('cannot be judged: 2 of 3 requests have no price');
    expect(budgetCannotBeJudged(9, 9)).toBe('cannot be judged: 9 of 9 requests have no price');
  });
});

describe('budgetIsFloor', () => {
  it('should be a floor when the read is partial or some request has no price, and only then', () => {
    expect(budgetIsFloor({ unpriced: 0 })).toBe(false);
    expect(budgetIsFloor({})).toBe(false);
    expect(budgetIsFloor({ unpriced: 1 })).toBe(true);
    expect(budgetIsFloor({ unpriced: 0, partial: true })).toBe(true);
  });
});

describe('budgetAmountWords', () => {
  it('should say "at least" for a floor and the amount itself otherwise', () => {
    expect(budgetAmountWords('$12.40', true)).toBe('at least $12.40');
    expect(budgetAmountWords('$12.40', false)).toBe('$12.40');
  });
});
