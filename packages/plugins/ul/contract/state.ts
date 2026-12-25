import { defineState } from '@ferretry/kernel/contract';
import { WordsFileSchema } from './words.ts';

/** One small file per namespace: a damaged one takes only its own words away. */
export const WORDS = defineState({
  name: 'words',
  path: 'words/*.json',
  store: 'json',
  format: 1,
  // 100 words, each with its names and its meaning at their longest, fit in it.
  maxBytes: 512 * 1024,
  onDamaged: {
    narrower: 'the words of this one item, topic or project are not explained; every other place keeps its words',
  },
  schema: WordsFileSchema,
});
