/** Which questions give a right by their yes: known by who raised them and by their raise key, never by their words. */
import { expect, test } from 'bun:test';
import {
  GH_FINAL_QUESTION_KEY,
  GH_QUESTION_KEY,
  isRightQuestion,
  MERGE_QUESTION_KEY,
} from '../../contract/v2/index.ts';

test('a merge, a push, a GitHub command and a topic’s "Keep going on its own" give a right', () => {
  expect(isRightQuestion({ raiser: 'git-accounts', raiseKey: `${MERGE_QUESTION_KEY}1` })).toBe(true);
  expect(isRightQuestion({ raiser: 'git-accounts', raiseKey: `${GH_QUESTION_KEY}1` })).toBe(true);
  expect(isRightQuestion({ raiser: 'git-accounts', raiseKey: `${GH_FINAL_QUESTION_KEY}1` })).toBe(true);
  expect(isRightQuestion({ raiser: 'board', raiseKey: 'board.autonomy:F1' })).toBe(true);
});

test('the same key from another raiser, another key, and none at all give none', () => {
  expect(isRightQuestion({ raiser: 'ferret-1', raiseKey: `${MERGE_QUESTION_KEY}1` })).toBe(false);
  expect(isRightQuestion({ raiser: 'ferret-1', raiseKey: `${GH_QUESTION_KEY}1` })).toBe(false);
  expect(isRightQuestion({ raiser: 'board', raiseKey: 'board.spec:F1' })).toBe(false);
  expect(isRightQuestion({ raiser: 'board', raiseKey: null })).toBe(false);
  expect(isRightQuestion({})).toBe(false);
});
