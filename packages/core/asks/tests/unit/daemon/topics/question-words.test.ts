import { describe, expect, test } from 'bun:test';
import { holdsQuestion } from '../../../../daemon/lib/topics/question-words.ts';

/** What the owner types: a question back is told from an answer by one mark, outside code, quotes, links and addresses. */
const ROWS: readonly (readonly [string, string, boolean])[] = [
  ['a plain question', 'What did we do last year?', true],
  ['his kind of words', 'red one? or blue, u pick', true],
  ['a question after a statement', 'Looks fine. Which one is cheaper?', true],
  ['a question with a closing quote', 'Did you say "later"?', true],
  ['a question in brackets', 'Is that safe (the second one)?', true],
  ['two marks', 'really??', true],
  ['a question on the second line', 'Go on.\nWhy not the first?', true],
  ['no mark', 'use the second one', false],
  ['a mark alone', '?', false],
  ['a space before the mark', 'what ?', true],
  ['a mark after two spaces', 'what  ?', false],
  ['a mark inside a word', 'is it a?b thing', false],
  ['an address with a query', 'see https://example.com/page?x=1 for it', false],
  ['an address with a question after it', 'see https://example.com/page?x=1 for it, ok?', true],
  ['a link with a mark in its target', 'take [this](https://example.com/a?b=c) one', false],
  ['inline code with a mark', 'run `a ?` and tell me', false],
  ['a fenced block with a mark', 'the error was:\n```\nwhy not?\n```\nuse the second', false],
  ['an unclosed fence', 'the error was:\n```\nwhy not?', false],
  ['a quoted line', '> why not the second?\nyes, the second', false],
  ['a quoted line and a question of his own', '> why not the second?\nand the third?', true],
  ['empty', '', false],
];

describe('holdsQuestion', () => {
  for (const [name, words, asks] of ROWS) {
    test(`${name}: ${asks ? 'a question back' : 'an answer'}`, () => {
      expect(holdsQuestion(words)).toBe(asks);
    });
  }
});
