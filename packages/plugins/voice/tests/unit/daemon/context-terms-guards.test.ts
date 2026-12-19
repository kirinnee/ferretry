import { describe, expect, test } from 'bun:test';
import { hasStopWord, isStopWordOnly } from '../../../contract/backchannel.ts';
import { Corrector } from '../../../daemon/lib/stream/correct.ts';
import { extractTerms, repairWithTerms } from '../../../daemon/lib/stream/context-terms.ts';

/**
 * Round-2 review of PR 3627. Two promises the repair must keep whatever the conversation holds:
 *  - a STOP WORD (stop, wait, no, pause, cancel) or STOP PHRASE (hold on, shut up) is never lost, bare or inside a phrase;
 *  - an everyday word is never rewritten into a word-with-digits term unless the person said digits or number words.
 */
const repairIn = (said: string, messages: readonly string[]): string =>
  repairWithTerms(said, extractTerms(messages)).text;

describe('a stop word is never lost inside a phrase', () => {
  const messages = ['I checked with Kansell this morning.'];

  test.each([
    'Cancel that.',
    'cancel it',
    'cancel please',
    'Stop. Cancel that.',
    'Cancel, Kansell.',
    'please cancel that',
    'wait for that',
    'Okay pause now',
    'hold on a second',
    'shut up now',
    'no that is wrong',
    'stop that please',
  ])('%p keeps every word it was heard with', said => {
    expect(repairIn(said, messages)).toBe(said);
  });

  test('a stop word is a stop word before and after repair, in the corrector too', () => {
    const terms = extractTerms(messages);
    const corrector = new Corrector({
      parts: () => ({ streamId: 's', terms: () => terms, log: { info: () => undefined } }),
      ferretId: () => 'f',
    });
    for (const said of ['Cancel that.', 'cancel it', 'cancel please', 'Stop. Cancel that.', 'Cancel, Kansell.']) {
      for (const out of [corrector.fix(said), corrector.final(said, 1)]) {
        expect(hasStopWord(out)).toBe(hasStopWord(said));
        expect(isStopWordOnly(out)).toBe(isStopWordOnly(said));
        expect(out).toBe(said);
      }
    }
  });

  test('a stop word never joins a run, and the words around it are still repaired', () => {
    expect(repairIn('cancel that, then cansel the thing', ['We asked Kansell about it.'])).toBe(
      'cancel that, then Kansell the thing',
    );
  });

  test('a stop word that is a near miss of a term is still the stop word', () => {
    for (const term of ['Waitress', 'Pausen', 'Stopper', 'Cancelo']) {
      const said = `please ${term === 'Waitress' ? 'wait' : term === 'Pausen' ? 'pause' : term === 'Stopper' ? 'stop' : 'cancel'} now`;
      expect(hasStopWord(repairIn(said, [`We asked about ${term} earlier.`]))).toBe(true);
    }
  });
});

describe('an everyday word is never rewritten into a word-with-digits term', () => {
  const messages = [
    'Train2 is pushed; round2 review found 5 blockers. The speaker2 track and reply2 path, worker3, patch4 are next.',
  ];

  test.each([
    ['put it in the train', 'put it in the train'],
    ['how did the review go this round', 'how did the review go this round'],
    ['the speaker is too loud', 'the speaker is too loud'],
    ['send a reply', 'send a reply'],
    ['restart the worker', 'restart the worker'],
    ['apply the patch', 'apply the patch'],
    ['merge the commit', 'merge the commit'],
  ])('%p stays as it was', (said, expected) => {
    expect(repairIn(said, messages)).toBe(expected);
  });

  test('a term with digits is still put back when digits or number words were heard', () => {
    expect(repairIn('put it in the train 2', messages)).toBe('put it in the Train2');
    expect(repairIn('restart worker 3 now', messages)).toBe('restart worker3 now');
    expect(repairIn('read sha 256 sums', ['The sha256 sums the clip.'])).toBe('read sha256 sums');
  });

  test('a single heard word is judged by its own length, not the term it is near', () => {
    // "round" is 5 letters: it gets no edit, so it can never become the 6-letter "round2" even with a digit elsewhere.
    expect(repairIn('the round 5 blockers', messages)).toBe('the round 5 blockers');
  });
});
