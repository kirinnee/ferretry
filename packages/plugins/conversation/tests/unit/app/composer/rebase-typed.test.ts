import { describe, expect, test } from 'bun:test';
import { rebaseTyped } from '../../../../app/composer/rebase-typed.ts';

/** [name, shown, typed, written, wanted]: the field showed `shown`, a key made it `typed`, and `written` was written into the box and not drawn yet. */
const CASES: readonly (readonly [string, string, string, string, string])[] = [
  ['words given back in front, a short text in the box', 'c', 'ch', 'please check\nc', 'please check\nch'],
  ['the same, one letter that stands in the words too', 't', 'th', 'then go home\nt', 'then go home\nth'],
  ['the same, a letter that is the last of the words', 'a', 'an', 'what a day\na', 'what a day\nan'],
  [
    'words given back in front, a key in the middle of the shown text',
    'and then',
    'and Xthen',
    'first words\nand then',
    'first words\nand Xthen',
  ],
  [
    'a deletion takes its letters out of the shown part only',
    'and then',
    'and the',
    'first words\nand then',
    'first words\nand the',
  ],
  [
    'a key at the front of the shown text stays in front of its words',
    'and then',
    'xand then',
    'and then more words',
    'xand then more words',
  ],
  ['an empty box that received words takes the key behind them', '', 'x', 'first words', 'first wordsx'],
  ['dictated into the middle of the shown text', 'one three', 'one threex', 'one two three', 'one two threex'],
  ['another device typed in the middle', 'one two', 'one twox', 'one big two', 'one big twox'],
  ['a recalled message replaces a half-typed box', 'dra', 'draf', 'an older message', 'an older messagef'],
  ['the same with longer words', 'half typed', 'half typedx', 'the recalled message', 'the recalled messagex'],
  [
    'a key that only deleted leaves the replacing words alone',
    'half typed',
    'half type',
    'the recalled message',
    'the recalled message',
  ],
  ['a send emptied the box: the sent words do not come back', 'hello', 'hellox', '', 'x'],
  ['a phone keyboard rewrites the last word, words in front', 'teh', 'the ', 'first words\nteh', 'first words\nthe '],
  [
    'a phone keyboard rewrites the last word, words replaced',
    'and teh',
    'and the ',
    'something else',
    'something elsehe ',
  ],
];

describe('a key typed before the box drew words written into it', () => {
  for (const [name, shown, typed, written, wanted] of CASES)
    test(name, () => {
      expect(rebaseTyped(shown, typed, written)?.text).toBe(wanted);
    });

  test('the caret goes behind what the key put in', () => {
    const done = rebaseTyped('and then', 'and thenx', 'first words\nand then', 9);
    expect(done).toEqual({ text: 'first words\nand thenx', caret: 'first words\nand thenx'.length });
    expect(rebaseTyped('hello', 'hellox', '')).toEqual({ text: 'x', caret: 1 });
  });

  test('says nothing when there is nothing to do: the box already shows the written words', () => {
    expect(rebaseTyped('same', 'samex', 'same')).toBeUndefined();
  });
});
