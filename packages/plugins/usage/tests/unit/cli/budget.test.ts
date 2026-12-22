import { describe, expect, test } from 'bun:test';
import { editedBudget } from '../../../cli/lib/budget.ts';

describe('editedBudget', () => {
  test('--clear removes the budget', () => {
    expect(editedBudget({ daily: { hard: 10 } }, { clear: true })).toBeUndefined();
  });

  test('edits only the levels named, keeping the others', () => {
    expect(editedBudget({ daily: { trigger: 4, hard: 6 } }, { dailyHard: 8, weeklyTrigger: 30 })).toEqual({
      daily: { trigger: 4, hard: 8 },
      weekly: { trigger: 30 },
    });
  });

  test('turning every level off leaves no budget at all', () => {
    expect(
      editedBudget({ daily: { trigger: 4 }, weekly: { hard: 9 } }, { dailyTrigger: 'off', weeklyHard: 'off' }),
    ).toBeUndefined();
    expect(editedBudget(undefined, {})).toBeUndefined();
  });
});
