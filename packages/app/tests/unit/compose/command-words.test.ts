import { describe, expect, test } from 'bun:test';
import { isCommandWords } from '../../../src/compose/command-words.ts';

describe('a command in a message box', () => {
  test.each([
    '/compact',
    '  /model opus',
    '/plugin:skill do it',
    '!ls -la',
    '!git status',
    '$review',
    '$review the page',
  ])('%s is one', words => {
    expect(isCommandWords(words)).toBe(true);
  });
  test.each([
    '',
    'why at six?',
    '/home/me is full',
    '/ or a comma',
    '!A5 is done',
    '!A12',
    '! no',
    '!!',
    '$5 is fine',
    'use /compact',
    '1/2',
  ])('%s is words', words => {
    expect(isCommandWords(words)).toBe(false);
  });
});
