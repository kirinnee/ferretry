import { describe, expect, it } from 'bun:test';
import { budgetCannotBeJudged, budgetFloorWords } from '../../../contract/index.ts';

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

describe('budgetFloorWords', () => {
  it('should say "has" for one request and "have" for more', () => {
    expect(budgetFloorWords(1)).toBe('at least, 1 request has no price');
    expect(budgetFloorWords(4)).toBe('at least, 4 requests have no price');
  });
});
