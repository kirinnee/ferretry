import { describe, expect, test } from 'bun:test';
import {
  CONTEXT_WORD_LIMITS,
  type ContextWord,
  mergeWordLayers,
  wordFilePlaces,
} from '../../../../daemon/lib/context-words/index.ts';

const word = (term: string, from: string, aliases?: string[]): ContextWord => ({
  term,
  ...(aliases === undefined ? {} : { aliases }),
  meaning: `${term} from ${from}`,
  from,
});

describe('where a context keeps its words', () => {
  test('goes from the working folder up to the root, nearest first, then the root’s docs places', () => {
    expect(wordFilePlaces('/work/garden/beds/north', '/work/garden')).toEqual([
      '/work/garden/beds/north/UL.yaml',
      '/work/garden/beds/UL.yaml',
      '/work/garden/UL.yaml',
      '/work/garden/docs/UL.yaml',
      '/work/garden/docs/standards/UL.yaml',
      '/work/garden/docs/domain/UL.yaml',
    ]);
  });

  test('a working folder equal to the root asks the root once', () => {
    const places = wordFilePlaces('/work/garden', '/work/garden');
    expect(places[0]).toBe('/work/garden/UL.yaml');
    expect(new Set(places).size).toBe(places.length);
  });

  test('a folder outside the project, or a path that climbs, gets no places', () => {
    expect(wordFilePlaces('/elsewhere/x', '/work/garden')).toEqual([]);
    expect(wordFilePlaces('/work/garden-two/x', '/work/garden')).toEqual([]);
    expect(wordFilePlaces('/work/garden/../secrets', '/work/garden')).toEqual([]);
    expect(wordFilePlaces('/work/garden', '/')).toEqual([]);
  });

  test('never looks at more folders than the bound, however deep the work folder is', () => {
    const deep = `/work/garden/${Array.from({ length: 30 }, (_, index) => `d${index}`).join('/')}`;
    const places = wordFilePlaces(deep, '/work/garden');
    const folderPlaces = places.filter(place => !place.startsWith('/work/garden/docs/'));
    expect(folderPlaces).toHaveLength(CONTEXT_WORD_LIMITS.depth);
    expect(folderPlaces[0]).toBe(`${deep}/UL.yaml`);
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
