import { describe, expect, test } from 'bun:test';
import {
  CONTEXT_WORD_LIMITS,
  type ContextWord,
  mergeWordLayers,
  UL_PLACES,
} from '../../../../daemon/lib/context-words/index.ts';

const word = (term: string, from: string, aliases?: string[]): ContextWord => ({
  term,
  ...(aliases === undefined ? {} : { aliases }),
  meaning: `${term} from ${from}`,
  from,
});

describe('where a project keeps its words', () => {
  test('four fixed places, the root first: no walk up from a work folder and no search of the repository', () => {
    expect(UL_PLACES).toEqual(['UL.yaml', 'docs/UL.yaml', 'docs/standards/UL.yaml', 'docs/domain/UL.yaml']);
  });
});

describe('merging words, nearest first', () => {
  test('the nearest layer keeps a word; a farther word of the same name is left out', () => {
    const merged = mergeWordLayers([
      { words: [word('Seedling', 'the folder')] },
      { words: [word('seedling', 'the project'), word('compost', 'the project')] },
    ]);
    expect(merged.map(entry => [entry.term, entry.from])).toEqual([
      ['Seedling', 'the folder'],
      ['compost', 'the project'],
    ]);
  });

  test('an alias that a nearer word already holds is dropped, the rest of the word stays', () => {
    const merged = mergeWordLayers([
      { words: [word('heap', 'near', ['pile'])] },
      { words: [word('compost', 'far', ['Pile', 'bin'])] },
    ]);
    expect(merged[1]).toEqual({ term: 'compost', aliases: ['bin'], meaning: 'compost from far', from: 'far' });
  });

  test('a far word whose only names are taken disappears whole', () => {
    expect(
      mergeWordLayers([{ words: [word('a', 'n', ['b'])] }, { words: [word('B', 'f')] }]).map(entry => entry.term),
    ).toEqual(['a']);
  });

  test('holds at most the merged bound and keeps the nearest', () => {
    const near = Array.from({ length: CONTEXT_WORD_LIMITS.merged }, (_, index) => word(`n${index}`, 'near'));
    const merged = mergeWordLayers([{ words: near }, { words: [word('far one', 'far')] }]);
    expect(merged).toHaveLength(CONTEXT_WORD_LIMITS.merged);
    expect(merged.every(entry => entry.from === 'near')).toBe(true);
  });

  test('no layers, no words', () => {
    expect(mergeWordLayers([])).toEqual([]);
  });
});

describe('merging words of a part', () => {
  test('the part a word is the language of goes with it, and a word of the whole project carries none', () => {
    const merged = mergeWordLayers([
      { words: [{ ...word('basket', 'project'), space: 'Orders' }] },
      { words: [word('basket', 'project'), word('bed', 'project')] },
    ]);
    expect(merged.map(each => [each.term, each.space])).toEqual([
      ['basket', 'Orders'],
      ['bed', undefined],
    ]);
  });
});
