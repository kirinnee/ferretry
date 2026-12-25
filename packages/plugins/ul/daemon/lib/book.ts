import type { ShownWord, Word, WordSpace, WordsChange } from '../../contract/index.ts';
import { MAX_SPACE_WORDS, WordSchema } from '../../contract/index.ts';

/** Where the words of a namespace are kept. A read that fails throws: damaged words are never answered as none. */
export interface WordStore {
  read(space: WordSpace): Promise<readonly Word[]>;
  /** One namespace is changed by one caller at a time. */
  update(space: WordSpace, change: (words: readonly Word[]) => readonly Word[]): Promise<readonly Word[]>;
}

/** The namespace would hold more words than it may: nothing was written. */
export class TooManyWordsError extends Error {
  override readonly name = 'TooManyWordsError';
  constructor() {
    super(`at most ${MAX_SPACE_WORDS} words are explained in one place: take one off first`);
  }
}

const keyOf = (name: string): string => name.trim().toLowerCase();

/** The words after a change: a word goes by any of its names, keeps its place when its meaning changes, and a new one goes last. */
export function changed(words: readonly Word[], { set, remove }: WordsChange): readonly Word[] {
  const gone = new Set(remove.map(keyOf));
  const next = new Map(
    words
      .filter(word => ![word.term, ...(word.aliases ?? [])].some(name => gone.has(keyOf(name))))
      .map(word => [keyOf(word.term), word]),
  );
  for (const word of set) next.set(keyOf(word.term), word);
  if (next.size > MAX_SPACE_WORDS) throw new TooManyWordsError();
  return [...next.values()];
}

/** The plural a reader would write. The page matches whole words only, so it is one more name of the word. */
export const pluralOf = (name: string): string | undefined =>
  !/\p{L}$/u.test(name) || /[^s]s$/iu.test(name)
    ? undefined
    : `${name}${/(?:ss|x|z|ch|sh)$/iu.test(name) ? 'es' : 's'}`;

/** A drawn word has at most so many other names; the plurals made here are the first left out. */
const DRAWN_NAMES = 12;

/** The words of a namespace as a page draws them, each saying where it comes from. */
export function shownWords(words: readonly Word[], from: ShownWord['from']): ShownWord[] {
  return words.map(({ term, aliases = [], meaning }) => {
    const seen = new Set([keyOf(term)]);
    const plurals = [term, ...aliases].map(pluralOf).filter(name => name !== undefined);
    // The name as it was written stands before a plural made here.
    const others = [...aliases, ...plurals]
      .filter(name => !seen.has(keyOf(name)) && seen.add(keyOf(name)) !== undefined)
      .slice(0, DRAWN_NAMES);
    return { term, ...(others.length === 0 ? {} : { aliases: others }), meaning, from };
  });
}

/** The words that are explained in a namespace, read and written. */
export class WordBook {
  constructor(private readonly store: WordStore) {}

  async words(space: WordSpace): Promise<ShownWord[]> {
    return shownWords(await this.store.read(space), space.kind);
  }

  /** The words an item is raised with. One this plugin would refuse (a name too long to draw) is left out, never the others with it. */
  async keep(item: string, words: readonly { readonly term: string; readonly meaning: string }[]): Promise<void> {
    const set = words.flatMap(word => WordSchema.safeParse(word).data ?? []);
    if (set.length > 0) await this.change({ kind: 'item', id: item }, { set, remove: [] });
  }

  async change(space: WordSpace, change: WordsChange): Promise<ShownWord[]> {
    return shownWords(await this.store.update(space, words => changed(words, change)), space.kind);
  }
}
