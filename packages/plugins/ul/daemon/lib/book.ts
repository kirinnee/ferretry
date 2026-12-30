import type { ShownWord, Word, WordSpace, WordsChange } from '../../contract/index.ts';
import { MAX_SPACE_WORDS } from '../../contract/index.ts';
import { mergeWordLayers } from './context-words/index.ts';

/** Where the words of a namespace are kept. A read that fails throws: damaged words are never answered as none. */
export interface WordStore {
  read(space: WordSpace): Promise<readonly Word[]>;
  /** One namespace is changed by one caller at a time. */
  update(space: WordSpace, change: (words: readonly Word[]) => readonly Word[]): Promise<readonly Word[]>;
}

/** The words a project's own repository explains (its `UL.yaml` files). Never throws: a project that cannot be read has no words. */
export interface ProjectWordSource {
  /** `place` is a project namespace id; a part's words say the part they are the language of (`space`). */
  read(place: string): Promise<readonly (Word & { readonly space?: string })[]>;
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
  return withPlurals(
    words.map(({ term, aliases, meaning }) => ({ term, ...(aliases === undefined ? {} : { aliases }), meaning, from })),
  );
}

/**
 * The words with their plurals made, as a page draws them. A plural that is already another word's name (or one of its
 * names) is not made: a page that matches whole words would otherwise find two meanings for one name.
 */
function withPlurals(words: readonly ShownWord[]): ShownWord[] {
  const taken = new Set(words.flatMap(word => [word.term, ...(word.aliases ?? [])].map(keyOf)));
  return words.map(({ term, aliases = [], meaning, from, space }) => {
    const seen = new Set([keyOf(term)]);
    const plurals = [term, ...aliases].flatMap(name => {
      const plural = pluralOf(name);
      return plural === undefined || taken.has(keyOf(plural)) ? [] : [plural];
    });
    // The name as it was written stands before a plural made here.
    const others = [...aliases, ...plurals]
      .filter(name => !seen.has(keyOf(name)) && seen.add(keyOf(name)) !== undefined)
      .slice(0, DRAWN_NAMES);
    return {
      term,
      ...(others.length === 0 ? {} : { aliases: others }),
      meaning,
      from,
      ...(space === undefined ? {} : { space }),
    };
  });
}

/** What the book says when a farther place could not be read, so a damaged file is found without any text turning wrong. */
export type WordWarn = (
  what: string,
  detail: Readonly<Record<string, string | number | boolean | null | undefined>>,
) => void;

/** The words that are explained in a namespace, read and written. */
export class WordBook {
  constructor(
    private readonly store: WordStore,
    private readonly projects: ProjectWordSource,
    private readonly warn: WordWarn = () => {},
  ) {}

  /**
   * The words that hold where a text stands: the places NEAREST FIRST (an item, then its topic, then its project). The
   * nearest place that explains a name keeps it; every word says which place it comes from. The place asked for (the first)
   * that cannot be read throws, as it does alone: damaged words are never answered as none. A FARTHER place that cannot be read
   * is left out and said in the log, so one damaged file takes only its own words away.
   */
  async words(places: readonly WordSpace[]): Promise<ShownWord[]> {
    const layers = await Promise.all(
      places.map(async (space, index) => {
        let read: readonly (Word & { readonly space?: string })[];
        try {
          read = space.kind === 'project' ? await this.projects.read(space.id) : await this.store.read(space);
        } catch (error) {
          if (index === 0) throw error;
          this.warn('the words of a farther place could not be read and are left out', {
            place: `${space.kind}/${space.id}`,
            error: error instanceof Error ? error.message : String(error),
          });
          read = [];
        }
        return {
          words: read.map(({ term, aliases, meaning, space: part }) => ({
            term,
            ...(aliases === undefined ? {} : { aliases }),
            meaning,
            from: space.kind,
            ...(part === undefined ? {} : { space: part }),
          })),
        };
      }),
    );
    return withPlurals(mergeWordLayers(layers) as ShownWord[]);
  }

  async change(space: WordSpace, change: WordsChange): Promise<ShownWord[]> {
    return shownWords(await this.store.update(space, words => changed(words, change)), space.kind);
  }
}
