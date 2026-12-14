import { describe, expect, test } from 'bun:test';
import { ECHO_TAIL_MS, ECHO_WORDS_KEPT, splitEcho, wordsOf } from '../../../contract/index.ts';

/** When heard words are the reply coming back, misheard (`contract/echo.ts`). Every line here is invented. */

const REPLY = wordsOf(
  'Sea otters are one of the smallest marine mammals. They are the only mammals without a layer of blubber, so they depend on dense fur to keep warm. They live all along the Pacific coast of North America, and they eat sea urchins.',
);
const split = (heard: string, reply: readonly string[] = REPLY) => splitEcho(heard, reply);
const verdict = (heard: string, reply: readonly string[] = REPLY) => split(heard, reply).verdict;

describe('misheard echo of the reply is echo', () => {
  test.each([
    ['one word heard as two', 'They are the only mammals without a layer of blood rubber.'],
    ['a vowel slip', 'So they depend on dense for to keep warm.'],
    ['a merged pair', 'these otters are one of the smallest marine mammals'],
    ['an extra short word at the end', 'So they depend on dense for the.'],
    ['a short two-word echo', 'Only mammals.'],
    ['a stutter', 'they live all all along the Pacific coast'],
    ['a hesitation inside it', 'the smallest um marine mammals'],
  ])('%s', (_name, heard) => {
    expect(split(heard)).toEqual({ verdict: 'echo', kept: '' });
  });

  test('number words and digits are the same word', () => {
    expect(verdict('Set one hundred and twenty', wordsOf('I will set 1 hundred and 20 for you.'))).toBe('echo');
  });
});

describe('echo with the person in it is mixed, and kept is the person alone', () => {
  test('an interruption between two stretches of echo', () => {
    expect(
      split(
        'are one of the smallest marine mammals. They live all all along the Pacific. No, Mario, North America and they eat sea urchins.',
      ),
    ).toEqual({ verdict: 'mixed', kept: 'No, Mario' });
  });

  test('echo and then a request', () => {
    expect(split('They live all along the Pacific coast of North America, use the staging database')).toEqual({
      verdict: 'mixed',
      kept: 'use the staging database',
    });
  });

  test('the person first, then echo: the dangling punctuation goes', () => {
    expect(split('Wait, use the other file. The smallest marine mammals.')).toEqual({
      verdict: 'mixed',
      kept: 'Wait, use the other file',
    });
  });

  test('two stretches of the person are joined in order', () => {
    expect(
      split('Please check the logs the smallest marine mammals they depend on dense fur then email me the summary'),
    ).toEqual({ verdict: 'mixed', kept: 'Please check the logs then email me the summary' });
  });

  test('a stop word outside the echo is the person’s and is kept', () => {
    expect(split('are one of the smallest marine mammals. Stop.')).toEqual({ verdict: 'mixed', kept: 'Stop.' });
  });
});

describe('the person’s own words are a person', () => {
  test.each(['Yes', 'Continue', 'No', 'Thursday'])('a lone %p, even when the reply said it', heard => {
    expect(split(heard, wordsOf("Say yes or no, or I'll continue on Thursday."))).toEqual({
      verdict: 'person',
      kept: heard,
    });
  });

  test('a one-word near-miss of a name', () => {
    expect(verdict('Mario', wordsOf('Send the invite to Maria, then check your calendar.'))).toBe('person');
  });

  test('a changed value in the middle of the reply’s words', () => {
    const reply = wordsOf('Please switch to staging, then run all of the tests.');
    expect(split('Please switch to production then run all of the tests', reply)).toEqual({
      verdict: 'person',
      kept: 'Please switch to production then run all of the tests',
    });
  });

  test('a number that differs', () => {
    expect(verdict('open port 8081', wordsOf('I will open port 8080 for you.'))).toBe('person');
    expect(verdict('set it to nine', wordsOf('I will set it to none.'))).toBe('person');
  });

  test('a negation', () => {
    expect(verdict("Don't switch to staging", wordsOf('I will switch to staging now.'))).toBe('person');
  });

  test('two reply words inside a longer sentence of the person’s own', () => {
    expect(
      verdict('I think we should deploy the staging database tonight', wordsOf('Check staging database first.')),
    ).toBe('person');
  });

  test.each([
    'Can you read that back?',
    'Just check the calendar again and give me the new date.',
    "There's uh tournament tonight. I want to go play in the tournament. Should I practise first?",
  ])('a question of the person’s own: %p', heard => {
    expect(verdict(heard)).toBe('person');
  });
});

describe('a stop word', () => {
  test('inside an echo run is still echo: a reply that says "no" does not stop itself', () => {
    expect(verdict('there is no reason to wait for it', wordsOf('Sure, there is no reason to wait for it now.'))).toBe(
      'echo',
    );
  });

  test('alone is a person, even when the reply said it', () => {
    expect(verdict('stop', wordsOf('I will stop the build, then start it again.'))).toBe('person');
    expect(verdict('Hold on', wordsOf('Hold on while I check the build.'))).toBe('echo');
  });
});

describe('total', () => {
  test('no heard words, no spoken words, nothing but fillers and punctuation', () => {
    expect(verdict('')).toBe('person');
    expect(verdict('...')).toBe('person');
    expect(verdict('um uh')).toBe('person');
    expect(verdict('smallest marine mammals', [])).toBe('person');
  });

  test('more heard words than the reply window could hold is a person', () => {
    const many = Array.from({ length: ECHO_WORDS_KEPT + 1 }, () => 'mammals').join(' ');
    expect(verdict(many)).toBe('person');
  });

  test('a long reply window and long words are handled', () => {
    const reply = Array.from({ length: ECHO_WORDS_KEPT + 30 }, (_, at) => `word${at}`);
    expect(verdict(`${reply.at(-3)} ${reply.at(-2)} ${reply.at(-1)}`, reply)).toBe('echo');
    expect(verdict('a'.repeat(60) + ' ' + 'b'.repeat(60), REPLY)).toBe('person');
  });

  test('the tail is two seconds and the memory a hundred and twenty words', () => {
    expect(ECHO_TAIL_MS).toBe(2_000);
    expect(ECHO_WORDS_KEPT).toBe(120);
  });
});
