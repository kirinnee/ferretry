import { describe, expect, test } from 'bun:test';
import type { Word, WordSpace } from '../../contract/index.ts';
import {
  changed,
  pluralOf,
  type ProjectWordSource,
  shownWords,
  TooManyWordsError,
  WordBook,
  type WordStore,
} from '../../daemon/lib/book.ts';

const NAS: Word = { term: 'NAS', aliases: ['home disk'], meaning: 'The disk at home' };
const BED: Word = { term: 'bed', meaning: 'A strip of earth' };
/** A project with no words of its own. */
const NO_PROJECTS: ProjectWordSource = { read: async () => [] };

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
    expect(changed([NAS, BED], { set: [], remove: ['Home disk'] })).toEqual([BED]);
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
    const book = new WordBook(store, NO_PROJECTS);
    await book.change({ kind: 'item', id: 'A1' }, { set: [BED], remove: [] });
    expect((await book.words([{ kind: 'item', id: 'A1' }])).map(word => word.term)).toEqual(['bed']);
    expect(await book.words([{ kind: 'topic', id: 'A1' }])).toEqual([]);
  });
});

describe('the words that hold where a text stands', () => {
  const store = (files: Record<string, readonly Word[]>): WordStore => ({
    read: async space => files[`${space.kind}-${space.id}`] ?? [],
    update: async () => [],
  });
  const ITEM = { kind: 'item', id: 'A9' } as const;
  const TOPIC = { kind: 'topic', id: 'A3' } as const;
  const PROJECT = { kind: 'project', id: 'garden' } as const;

  test('the nearest place keeps a name and every word says where it comes from', async () => {
    const book = new WordBook(
      store({
        'item-A9': [{ term: 'bed', meaning: 'This item’s bed' }],
        'topic-A3': [
          { term: 'Bed', meaning: 'The topic’s bed' },
          { term: 'heap', meaning: 'Where scraps rot' },
        ],
      }),
      { read: async project => (project === 'garden' ? [{ term: 'seedling', meaning: 'A young plant' }] : []) },
    );
    expect(await book.words([ITEM, TOPIC, PROJECT])).toEqual([
      { term: 'bed', aliases: ['beds'], meaning: 'This item’s bed', from: 'item' },
      { term: 'heap', aliases: ['heaps'], meaning: 'Where scraps rot', from: 'topic' },
      { term: 'seedling', aliases: ['seedlings'], meaning: 'A young plant', from: 'project' },
    ]);
  });

  test('a plural that is another word’s name is not made, so one name never has two meanings', async () => {
    const book = new WordBook(
      store({
        'item-A9': [
          { term: 'bed', meaning: 'A strip of earth' },
          { term: 'beds', meaning: 'The whole plot' },
        ],
      }),
      NO_PROJECTS,
    );
    const shown = await book.words([ITEM]);
    expect(shown.find(word => word.term === 'bed')?.aliases).toBeUndefined();
  });

  test('one place alone is as it was, and one that cannot be read throws and is not answered as none', async () => {
    const book = new WordBook(store({ 'item-A9': [{ term: 'bed', meaning: 'm' }] }), NO_PROJECTS);
    expect((await book.words([ITEM])).map(word => word.from)).toEqual(['item']);
    const broken = new WordBook(
      {
        read: async space => {
          if (space.kind === 'topic') throw new Error('damaged');
          return [{ term: 'bed', meaning: 'm' }];
        },
        update: async () => [],
      },
      NO_PROJECTS,
    );
    await expect(broken.words([TOPIC, ITEM])).rejects.toThrow('damaged');
  });

  test('a FARTHER place that cannot be read is left out and said in the log; the place asked for still gives its words', async () => {
    const said: { what: string; detail: Readonly<Record<string, string | number | boolean | null | undefined>> }[] = [];
    const book = new WordBook(
      {
        read: async space => {
          if (space.kind === 'topic') throw new Error('damaged');
          return [{ term: 'bed', meaning: 'm' }];
        },
        update: async () => [],
      },
      NO_PROJECTS,
      (what, detail) => said.push({ what, detail }),
    );
    expect((await book.words([ITEM, TOPIC, PROJECT])).map(word => [word.term, word.from])).toEqual([['bed', 'item']]);
    expect(said).toHaveLength(1);
    expect(said[0]?.detail).toEqual({ place: 'topic/A3', error: 'damaged' });
  });
});

describe('the words of a part of a project', () => {
  const none: WordStore = { read: async () => [], update: async () => [] };
  const ORDERS = { kind: 'project', id: 'garden\u0001orders' } as const;
  const PROJECT = { kind: 'project', id: 'garden' } as const;
  const source: ProjectWordSource = {
    read: async place =>
      place === 'garden\u0001orders'
        ? [
            { term: 'seedling', meaning: 'A tray on the order', space: 'Orders' },
            { term: 'basket', meaning: 'What is picked', space: 'Orders' },
          ]
        : place === 'garden'
          ? [
              { term: 'seedling', meaning: 'A young plant' },
              { term: 'bed', meaning: 'A strip of earth' },
            ]
          : [],
  };

  test('a part before the project: the nearest keeps the word, and a part\'s word says its part while from stays "project"', async () => {
    expect(await new WordBook(none, source).words([ORDERS, PROJECT])).toEqual([
      { term: 'seedling', aliases: ['seedlings'], meaning: 'A tray on the order', from: 'project', space: 'Orders' },
      { term: 'basket', aliases: ['baskets'], meaning: 'What is picked', from: 'project', space: 'Orders' },
      { term: 'bed', aliases: ['beds'], meaning: 'A strip of earth', from: 'project' },
    ]);
  });

  test("without the part the project's own word stands, and carries no part", async () => {
    expect(await new WordBook(none, source).words([PROJECT])).toEqual([
      { term: 'seedling', aliases: ['seedlings'], meaning: 'A young plant', from: 'project' },
      { term: 'bed', aliases: ['beds'], meaning: 'A strip of earth', from: 'project' },
    ]);
  });
});
