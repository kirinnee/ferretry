import { describe, expect, test } from 'bun:test';
import { loneWords } from '../../../contract/index.ts';

const kinds = (texts: readonly string[]) => new Set(texts.map(loneWords));

describe('which turns are only a noise', () => {
  test('a nod, however it is written, also after a hesitation', () => {
    expect(kinds(['Okay.', 'ok', 'Right', 'sure!', 'Got it.', 'Mm-hm.', 'uh-huh', 'Um, okay.', 'okay okay'])).toEqual(
      new Set(['nod']),
    );
  });

  test('a breath or a start', () => {
    expect(kinds(['Mm.', 'uh', 'Um...', 'Hmm.', 'Ah', 'Oh.', 'uh, um'])).toEqual(new Set(['noise']));
  });

  test('one letter; "a" is a word of its own, and "I" begins a sentence', () => {
    expect(kinds(['S.', 'b', 'T'])).toEqual(new Set(['letter']));
    expect(kinds(['A', 'a.'])).toEqual(new Set(['a']));
    expect(loneWords('I')).toBeUndefined();
  });

  test('every answer, every sentence, every question and every other language is not one: it is always sent', () => {
    const sent = [
      'Yes.',
      'yeah',
      'Yep',
      'No.',
      'Stop.',
      'Wait',
      '7',
      'three',
      'Ship it',
      'Okay, do it.',
      'um yes',
      'cool',
    ];
    expect(kinds([...sent, 'Right?', 'Hmm?', 'S B', 'ja', 'sí', 'да', '好', '', '...'])).toEqual(new Set([undefined]));
  });
});
