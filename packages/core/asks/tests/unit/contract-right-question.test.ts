/** Which questions give a right by their yes: known by who raised them and by their raise key, never by their words. */
import { expect, test } from 'bun:test';
import {
  GH_FINAL_QUESTION_KEY,
  GH_QUESTION_KEY,
  isRightQuestion,
  MERGE_QUESTION_KEY,
  pullMark,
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

test('the key of a question about a pull request names that pull request, however its owner is written; another number is another mark', () => {
  // The first 24 digits of the SHA-256 of `octo/demo#7`: questions already on a machine carry it, so it never changes.
  expect(pullMark('octo/demo', 7)).toBe('ae066c82a85830f1f1fe3705:');
  expect(pullMark('Octo/Demo', 7)).toBe(pullMark('octo/demo', 7));
  expect(pullMark('octo/demo', 8)).not.toBe(pullMark('octo/demo', 7));
});
