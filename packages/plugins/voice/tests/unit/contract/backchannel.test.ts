import { describe, expect, test } from 'bun:test';
import {
  countRealWords,
  hasStopWord,
  interruptsWork,
  isBackchannel,
  isStopWordOnly,
  stopsSpeech,
  wordsOf,
} from '../../../contract/index.ts';

/** What a few heard words are worth (`contract/backchannel.ts`): backchannel is noise, a stop word is one word, the rest is real. */

describe('backchannel', () => {
  test.each([
    'Mm-hm.',
    'mm-hm',
    'Uh-huh',
    'hmm',
    'Yeah.',
    'yeah, okay',
    'Okay, got it.',
    'I see',
    'right',
    'Yep yep yep',
  ])('%p is nothing but a listener’s noise', text => {
    expect(isBackchannel(text)).toBe(true);
    expect(countRealWords(text)).toBe(0);
    expect(stopsSpeech(text)).toBe(false);
    expect(interruptsWork(text)).toBe(false);
  });

  test('anything with a real word is not backchannel, and empty text is not either', () => {
    expect(isBackchannel('yeah but wait')).toBe(false);
    expect(isBackchannel('yes please run the tests')).toBe(false);
    expect(isBackchannel('')).toBe(false);
    expect(isBackchannel('...')).toBe(false);
  });

  test('"got it" and "i see" are phrases: a lone "it" or "see" is a real word', () => {
    expect(countRealWords('it')).toBe(1);
    expect(countRealWords('see')).toBe(1);
    expect(isBackchannel('i see')).toBe(true);
  });
});

describe('stop words', () => {
  test.each(['stop', 'Stop!', 'wait', 'no', 'pause', 'cancel', 'hold on', 'Hold on a second', 'shut up'])(
    '%p stops the reply by itself, and the ferret’s work too',
    text => {
      expect(hasStopWord(text)).toBe(true);
      expect(stopsSpeech(text)).toBe(true);
      expect(interruptsWork(text)).toBe(true);
    },
  );

  test('"hold" or "shut" alone are not stop words, and a stop word inside another word is not one', () => {
    expect(hasStopWord('hold the line')).toBe(false);
    expect(hasStopWord('shut the door')).toBe(false);
    expect(hasStopWord('nothing stopped it')).toBe(false);
    expect(hasStopWord('know')).toBe(false);
  });
});

describe('how many real words it takes', () => {
  test('one real word is not enough to stop the reply; two are', () => {
    expect(stopsSpeech('banana')).toBe(false);
    expect(stopsSpeech('change the')).toBe(true);
    expect(stopsSpeech('yeah change the name')).toBe(true);
  });

  test('backchannel words do not count toward the two', () => {
    expect(stopsSpeech('yeah okay mm-hm change')).toBe(false);
    expect(stopsSpeech('yeah okay change name')).toBe(true);
  });

  test('stopping the ferret’s WORK takes three real words, not two', () => {
    expect(interruptsWork('please change')).toBe(false);
    expect(interruptsWork('please change the')).toBe(true);
    expect(interruptsWork('yeah yeah please change')).toBe(false);
  });

  test('words are lower-cased letters and digits; apostrophes join, punctuation splits', () => {
    expect(wordsOf("Don't STOP, me—now! 42")).toEqual(['dont', 'stop', 'me', 'now', '42']);
    expect(wordsOf('')).toEqual([]);
  });
});

describe('a turn that is only a stop word', () => {
  test.each([
    'Stop.',
    'stop',
    'Wait!',
    'hold on',
    'Shut up.',
    'stop stop',
    'Stop, uh',
    'Stop, er.',
    'Er, wait.',
    'uh, stop',
    'Um... wait',
    'okay stop',
    'hmm, hold on, uh-huh',
  ])('%p is only a stop word', text => {
    expect(isStopWordOnly(text)).toBe(true);
  });

  test.each([
    'no',
    'No.',
    'No, wait',
    'Stop, use the other file',
    'wait for the build',
    'yes',
    'hold the line',
    'uh',
    'er',
    'Stop, uh, tell me about the build',
    'No, uh, stop',
    '',
    '...',
  ])('%p is not only a stop word', text => {
    expect(isStopWordOnly(text)).toBe(false);
  });
});
