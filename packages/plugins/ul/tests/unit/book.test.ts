import { describe, expect, test } from 'bun:test';
import type { Word, WordSpace } from '../../contract/index.ts';
import { changed, pluralOf, shownWords, TooManyWordsError, WordBook, type WordStore } from '../../daemon/lib/book.ts';

const NAS: Word = { term: 'NAS', aliases: ['home disk'], meaning: 'The disk at home' };
const BED: Word = { term: 'bed', meaning: 'A strip of earth' };

describe('the words of one place', () => {
  test('a word gets its new meaning where it stood, a new one goes last, and one is taken off by its name in any case', () => {
    const next = changed([NAS, BED], {
      set: [
        { term: 'nas', meaning: 'New' },
        { term: 'tap', meaning: 'Water' },
      ],
      remove: ['BED'],
    });
    expect(next).toEqual([
      { term: 'nas', meaning: 'New' },
      { term: 'tap', meaning: 'Water' },
    ]);
    // Any of its names takes a word off.
    expect(changed([{ ...NAS, aliases: ['home disk'] }, BED], { set: [], remove: ['Home disk'] })).toEqual([BED]);
  });

  test('more words than a place holds are refused whole', () => {
    const many = Array.from({ length: 101 }, (_, n) => ({ term: `w${n}`, meaning: 'm' }));
    expect(() => changed([], { set: many, remove: [] })).toThrow(TooManyWordsError);
    expect(changed([], { set: many.slice(1), remove: [] })).toHaveLength(100);
  });

  test('a plural is one more name, and a word that has none, or is one, gets none', () => {
    expect(['bed', 'box', 'NAS', 'beds', 'C3', 'glass'].map(pluralOf)).toEqual([
      'beds',
      'boxes',
      undefined,
      undefined,
      undefined,
      'glasses',
    ]);
  });

  test('a page gets every other name once, never the word itself, and where it comes from', () => {
    expect(shownWords([NAS, { ...BED, aliases: ['beds', 'BED'] }], 'item')).toEqual([
      { term: 'NAS', aliases: ['home disk', 'home disks'], meaning: 'The disk at home', from: 'item' },
      { term: 'bed', aliases: ['beds'], meaning: 'A strip of earth', from: 'item' },
    ]);
  });

  test('the book reads and writes one place and leaves the others', async () => {
    const kept = new Map<string, readonly Word[]>();
    const key = (space: WordSpace) => `${space.kind}-${space.id}`;
    const store: WordStore = {
      read: async space => kept.get(key(space)) ?? [],
      update: async (space, change) => {
        kept.set(key(space), change(kept.get(key(space)) ?? []));
        return kept.get(key(space)) ?? [];
      },
    };
    const book = new WordBook(store);
    await book.change({ kind: 'item', id: 'A1' }, { set: [BED], remove: [] });
    expect((await book.words({ kind: 'item', id: 'A1' })).map(word => word.term)).toEqual(['bed']);
    expect(await book.words({ kind: 'topic', id: 'A1' })).toEqual([]);
    await book.keep('A2', [NAS, { term: 'x'.repeat(81), meaning: 'Too long to draw' }]);
    await book.keep('A3', []);
    expect((await book.words({ kind: 'item', id: 'A2' })).map(word => word.term)).toEqual(['NAS']);
    expect(kept.has('item-A3')).toBe(false);
  });
});
