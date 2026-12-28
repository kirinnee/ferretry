import { describe, expect, test } from 'bun:test';
import {
  editedBudget,
  ferretLoginFacts,
  ferretLoginWords,
  OWNER_ONLY_WORDS,
  UNREADABLE_FIRST_READ_WORDS,
  UNREADABLE_WORDS,
} from '../../../cli/lib/budget.ts';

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

describe('what a ferret is told about a budget', () => {
  const view = {
    budgets: [
      { login: 'work', paused: false },
      { login: 'home', paused: true },
    ],
  };

  test('a login in its view: paused or not, and never an amount, a limit or "no budget"', () => {
    expect(ferretLoginWords('work', view)).toMatch(/^work: not paused\./u);
    expect(ferretLoginWords('home', view)).toMatch(/^home: paused\./u);
    expect(ferretLoginWords('work', view)).not.toMatch(/\$|no budget/u);
  });

  test('a login that is not in its view: what a ferret can see, and nothing it cannot know', () => {
    const said = ferretLoginWords('walk', view);
    expect(said).toContain('A ferret can see only the budgeted logins its own ferrets run on');
    expect(said).not.toMatch(/no budget|paused/u);
  });

  test('--json carries only what is known: seen, and paused when seen', () => {
    expect(ferretLoginFacts('home', view)).toEqual({ login: 'home', seen: true, paused: true });
    expect(ferretLoginFacts('walk', view)).toEqual({ login: 'walk', seen: false });
  });

  test('the refusal and the unreadable sentences: "Nothing was changed" only where nothing was sent', () => {
    expect(OWNER_ONLY_WORDS).toContain('Only the owner can change a budget. Nothing was changed.');
    expect(UNREADABLE_WORDS).not.toContain('Nothing was changed');
    expect(UNREADABLE_WORDS).toContain('longer than 64 characters');
    expect(UNREADABLE_FIRST_READ_WORDS).toBe(`${UNREADABLE_WORDS} Nothing was changed.`);
  });
});
