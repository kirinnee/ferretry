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

  test('says nothing when the written text does not hold the shown one', () => {
    expect(rebaseTyped('old text', 'old textx', 'something else entirely')).toBeUndefined();
    expect(rebaseTyped('same', 'samex', 'same')).toBeUndefined();
  });
});
