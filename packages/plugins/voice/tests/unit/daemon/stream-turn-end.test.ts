import { describe, expect, test } from 'bun:test';
import { joinHeld, looksUnfinished } from '../../../daemon/lib/stream/turn-end.ts';

describe('looksUnfinished: the words stopped mid-sentence', () => {
  test.each([
    'Our budget for dinner is',
    'I want to',
    'check the logs and',
    'move it into a YAML file,',
    'so um',
    'wait...',
    'and then —',
  ])('%s is unfinished', text => {
    expect(looksUnfinished(text)).toBe(true);
  });

  test.each([
    'Can you rebase the PR?',
    'Open session.ts and look at it.',
    'please check the build',
    'merge it',
    'fix that',
    'do this.',
    '',
  ])('%s is finished', text => {
    expect(looksUnfinished(text)).toBe(false);
  });
});

describe('joinHeld: one message from the held words and what came next', () => {
  test("the continuation loses the decoder's capital", () => {
    expect(joinHeld('Our budget for dinner is', 'Thirty dollars for both of us.')).toBe(
      'Our budget for dinner is thirty dollars for both of us.',
    );
  });
  test('after a finished sentence the next one keeps its capital', () => {
    expect(joinHeld('Check the logs.', 'Then rebase.')).toBe('Check the logs. Then rebase.');
  });
  test('"I" stays capital', () => {
    expect(joinHeld('Tell them that', "I'm late.")).toBe("Tell them that I'm late.");
    expect(joinHeld('Tell them that', 'I will.')).toBe('Tell them that I will.');
  });
});
