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
  ['an order ending with ok', 'ok keep going ok?', false],
  ['an order with ok and more after the mark', 'faster ok? i need it asap', false],
  ['an order with etc and ok and more after', 'the whole list, etc ok? highest periority. report progress now', false],
  ['an order ending with right and a comma', 'yes do it, right?', false],
  ['an order ending with yknw', 'fix the three of them immediately yknw?', false],
  ['an order ending with you know', 'fix the three of them immediately you know?', false],
  ['two words and ok: the known edge', 'the numbers ok?', false],
  ['an order with do it', 'ok do it now ok?', false],
  ['a small word in front of a question', 'but is South ok?', true],
  ['ok in front of a question', 'ok is South ok?', true],
  ['and in front of a question', 'and why is that ok?', true],
  ['wait in front of a question', 'wait does it work ok?', true],
  ['a question word with its ending', "what's this one ok?", true],
  ['a question word without its apostrophe', 'whats this ok?', true],
  ['how is with its ending', "how's that ok?", true],
  ['wait in front of is', 'wait, is this ok?', true],
  ['and in front of is', 'and is it ok?', true],
  ['do with a question after it', 'do you think this is ok?', true],
  ['a curly mark in isn’t', 'isn’t that ok?', true],
  ['no mark at all in isnt', 'isnt that ok?', true],
  ['and in front of is South', 'and is South ok?', true],
  ['but in front of does', 'but does it work ok?', true],
  ['if at the beginning', 'if i merge it will it be ok?', true],
  ['ok alone', 'ok?', true],
  ['right alone', 'right?', true],
  ['one word and ok, nothing after', 'South ok?', true],
  ['a question with right', 'is this right?', true],
  ['a question with ok', 'is South ok?', true],
  ['a question with okay', 'would that be okay?', true],
  ['a question that looks like one', 'does it look right?', true],
  ['a question without a closing word', 'are these done?', true],
  ['a question with right and a comma', 'so South is cheaper, right?', true],
  ['a question with right and you', 'you mean South, right?', true],
  ['a closing word, and a real question after it', 'faster ok? and why not South?', true],
];

describe('holdsQuestion', () => {
  for (const [name, words, asks] of ROWS) {
    test(`${name}: ${asks ? 'a question back' : 'an answer'}`, () => {
      expect(holdsQuestion(words)).toBe(asks);
    });
  }
});
