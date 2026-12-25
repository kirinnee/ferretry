import { z } from 'zod';

/** Where a word holds. The nearest wins: an item's own word before its topic's, a topic's before its project's. */
export const WORD_SPACE_KINDS = ['item', 'topic', 'project'] as const;
export const WordSpaceKindSchema = z.enum(WORD_SPACE_KINDS);
export type WordSpaceKind = z.infer<typeof WordSpaceKindSchema>;

/** One namespace: an item (`A12`), a topic (`A7`) or a project (its id). */
export const WordSpaceSchema = z.strictObject({
  kind: WordSpaceKindSchema,
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u, 'an id is letters, digits, - and _'),
});
export type WordSpace = z.infer<typeof WordSpaceSchema>;

/** As long as an item may be raised with, so no word of an item is left out; the prose engine draws both whole. */
export const MAX_WORD_LENGTH = 80;
export const MAX_MEANING_LENGTH = 400;
export const MAX_WORD_ALIASES = 8;
/** The most words of one namespace. */
export const MAX_SPACE_WORDS = 100;

const name = z
  .string()
  .trim()
  .min(1)
  .max(MAX_WORD_LENGTH)
  .refine(text => !/\p{Cc}/u.test(text), 'a word is one line');

/** A word, the other names it goes by, and what it means in plain words. */
export const WordSchema = z.strictObject({
  term: name,
  aliases: z.array(name).max(MAX_WORD_ALIASES).optional(),
  meaning: z.string().trim().min(1).max(MAX_MEANING_LENGTH),
});
export type Word = z.infer<typeof WordSchema>;

/** The words that hold in one namespace, whole: `state/ul/words/<kind>-<id>.json`. */
export const WordsFileSchema = z.strictObject({
  format: z.literal(1),
  words: z.array(WordSchema).max(MAX_SPACE_WORDS),
});
export type WordsFile = z.infer<typeof WordsFileSchema>;

/** A word as a page draws it: `aliases` hold its plurals too, and `from` says which namespace it comes from. */
export const ShownWordSchema = z.object({
  term: z.string(),
  aliases: z.array(z.string()).optional(),
  meaning: z.string(),
  from: WordSpaceKindSchema,
});
export type ShownWord = z.infer<typeof ShownWordSchema>;

export const ShownWordsSchema = z.object({ words: z.array(ShownWordSchema) });

/** Words to explain (a word already there gets the new meaning) and words to take off, by name in any case. */
export const WordsChangeSchema = z.strictObject({
  set: z.array(WordSchema).max(MAX_SPACE_WORDS).default([]),
  remove: z.array(z.string().max(MAX_WORD_LENGTH)).max(MAX_SPACE_WORDS).default([]),
});
export type WordsChange = z.infer<typeof WordsChangeSchema>;
