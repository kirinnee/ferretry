import { describe, expect, test } from 'bun:test';
import { lineSentence, queuedSentence, STARTS_BY_ITSELF, waitsInLine } from '../../../contract/start-line-words.ts';
import { WAIT_TEXT_MAX } from '../../../contract/index.ts';
import { lineWords, startNoteWords } from '../../../daemon/lib/ferrets/start-line.ts';

const REASONS = ['memory', 'disk', 'load', 'daemon', 'delay'] as const;

describe('the start line words, one source', () => {
  test('say what it waits for, where it stands and that it starts by itself, about the ferret', () => {
    expect(lineSentence('memory', 2)).toBe('waits for memory, 2 ahead of it, starts by itself');
    expect(lineSentence('memory', 1)).toBe('waits for memory, 1 ahead of it, starts by itself');
    expect(lineSentence('memory', 0)).toBe('waits for memory, it is next, starts by itself');
    expect(lineSentence('memory', -1)).toBe('waits for memory, it is next, starts by itself');
    expect(STARTS_BY_ITSELF).toBe('starts by itself');
  });

  test('never speak to the reader, for any reason and any place in the line', () => {
    for (const reason of REASONS)
      for (const ahead of [0, 1, 2, 9, 10, 99, 100, 199]) {
        const words = lineWords(reason, ahead);
        expect(words, words).not.toMatch(/\byou\b|\byour\b/iu);
        expect(words, words).toMatch(/^waits for .+, (it is next|\d+ ahead of it), starts by itself$/u);
      }
  });

  test('fit the 80 characters a list may keep of a wait, for every reason, with the longest place the line can give (200)', () => {
    for (const reason of REASONS)
      for (const ahead of [0, 9, 99, 199])
        expect(lineWords(reason, ahead).length, lineWords(reason, ahead)).toBeLessThanOrEqual(WAIT_TEXT_MAX);
  });

  test('the note of 4909 for a sender keeps its own sentences, and still says that it starts by itself', () => {
    for (const reason of REASONS) expect(startNoteWords(reason)).toContain(STARTS_BY_ITSELF);
  });
});

describe('what fy new says of a start in line', () => {
  const condition = 'waits for memory, 2 ahead of it, starts by itself';

  test('names the ferret, where it stands, that it starts by itself and that its lead is told', () => {
    expect(queuedSentence('nova', condition, true)).toBe(
      'nova waits for memory, 2 ahead of it. It starts by itself, and you are told when it does.',
    );
  });

  test('ends after "starts by itself" when nobody would be told', () => {
    expect(queuedSentence('nova', condition, false)).toBe('nova waits for memory, 2 ahead of it. It starts by itself.');
  });

  test('says a condition that does not end with the short form as it is, never half a sentence', () => {
    for (const odd of [
      '',
      'something else',
      'waits for memory, 2 ahead of it',
      'starts by itself',
      'waits for memory, starts by itself ',
      ', starts by itself',
    ]) {
      const said = queuedSentence('nova', odd, true);
      expect(said).toBe(`nova: ${odd}.`);
      expect(said).not.toContain('you are told');
    }
  });
});

describe('the place a wait says', () => {
  test('is the place in the line, and nothing for words that are not the line’s', () => {
    expect(waitsInLine(lineSentence('memory', 2))).toBe('2 ahead of it');
    expect(waitsInLine(lineSentence('the machine to be less busy', 0))).toBe('it is next');
    expect(waitsInLine('a green build')).toBeUndefined();
    expect(waitsInLine(undefined)).toBeUndefined();
  });
});
