import { expect, test } from 'bun:test';
import { countConfigProblems } from '../../../contract/index.ts';
import { countProblems, moreIssues } from '../../../host/config/check.ts';

test('a count of problems: one each, and the "N more not listed here" item for the number it carries (the same for PUT and the field saves)', () => {
  expect(countConfigProblems([])).toBe(0);
  expect(countConfigProblems([{ message: 'a' }, { message: 'b' }])).toBe(2);
  const more = moreIssues('limits.yaml', 7);
  expect(countConfigProblems([{ message: 'a' }, more])).toBe(8);
  expect(countProblems([{ message: 'a' }, more])).toBe(8);
});
