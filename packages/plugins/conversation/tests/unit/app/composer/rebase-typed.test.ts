import { describe, expect, test } from 'bun:test';
import { rebaseTyped } from '../../../../app/composer/rebase-typed.ts';

describe('a key typed before the box drew words written into it', () => {
  test('lands behind the shown text, inside the words that were put in front of it', () => {
    expect(rebaseTyped('and then', 'and thenx', 'first words\nand then')).toEqual({
      text: 'first words\nand thenx',
      caret: 'first words\nand thenx'.length,
    });
  });

  test('lands in the middle of the shown text where it was typed', () => {
    expect(rebaseTyped('and then', 'and Xthen', 'first words\nand then')).toEqual({
      text: 'first words\nand Xthen',
      caret: 'first words\nand X'.length,
    });
  });

  test('a deletion takes its letters out of the shown part only', () => {
    expect(rebaseTyped('and then', 'and the', 'first words\nand then')).toEqual({
      text: 'first words\nand the',
      caret: 'first words\nand the'.length,
    });
  });

  test('words dictated behind the shown text leave a key where it was typed', () => {
    expect(rebaseTyped('and then', 'xand then', 'and then more words')).toEqual({
      text: 'xand then more words',
      caret: 1,
    });
  });

  test('an empty box that received words takes the key behind them', () => {
    expect(rebaseTyped('', 'x', 'first words')).toEqual({ text: 'first wordsx', caret: 'first wordsx'.length });
  });

  test('says nothing when there is nothing to do: the box already shows the written words', () => {
    expect(rebaseTyped('same', 'samex', 'same')).toBeUndefined();
  });

  test('words that replace the shown ones take the letters typed BEHIND them, never the old text back', () => {
    // A recalled message or a quote replaced a half-typed box.
    expect(rebaseTyped('half typed', 'half typedx', 'the recalled message')).toEqual({
      text: 'the recalled messagex',
      caret: 'the recalled messagex'.length,
    });
    // A send emptied the box: the sent words do not come back with the next key.
    expect(rebaseTyped('hello there', 'hello therex', '')).toEqual({ text: 'x', caret: 1 });
  });

  test('a key that only deleted leaves replacing words as they are', () => {
    expect(rebaseTyped('half typed', 'half type', 'the recalled message')).toEqual({
      text: 'the recalled message',
      caret: 'the recalled message'.length,
    });
  });

  test('a phone keyboard that rewrites the last word is one edit of several letters', () => {
    // Autocorrect: "teh" becomes "the " inside the shown text, which stands in the written words.
    expect(rebaseTyped('and teh', 'and the ', 'first words\nand teh')).toEqual({
      text: 'first words\nand the ',
      caret: 'first words\nand the '.length,
    });
    // Where the written words do not hold the shown text only the letters the key put in go behind them ("the" lost its "t": it was shown text).
    expect(rebaseTyped('and teh', 'and the ', 'something else')).toEqual({
      text: 'something elsehe ',
      caret: 'something elsehe '.length,
    });
  });
});
