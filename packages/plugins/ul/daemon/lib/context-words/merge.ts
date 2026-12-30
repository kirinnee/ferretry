import { CONTEXT_WORD_LIMITS, type ContextWord } from './limits.ts';

/** One layer of words, as read from one place. */
type WordLayer = { readonly words: readonly ContextWord[] };

const key = (name: string): string => name.toLowerCase();

/**
 * Merges layers into one list, the NEAREST layer first: the first layer to name
 * a word (by its term or one of its aliases, case aside) keeps it, and a later
 * layer's word of the same name is left out. A later word whose alias clashes
 * with a kept name loses that alias and keeps the rest. At most the merged bound.
 */
export function mergeWordLayers(layers: readonly WordLayer[]): readonly ContextWord[] {
  const taken = new Set<string>();
  const kept: ContextWord[] = [];
  for (const layer of layers) {
    for (const word of layer.words) {
      if (kept.length >= CONTEXT_WORD_LIMITS.merged) return kept;
      if (taken.has(key(word.term))) continue;
      const aliases = (word.aliases ?? []).filter(alias => !taken.has(key(alias)));
      taken.add(key(word.term));
      for (const alias of aliases) taken.add(key(alias));
      const space = word.space === undefined ? {} : { space: word.space };
      kept.push(
        aliases.length === 0
          ? { term: word.term, meaning: word.meaning, from: word.from, ...space }
          : { term: word.term, aliases, meaning: word.meaning, from: word.from, ...space },
      );
    }
  }
  return kept;
}
