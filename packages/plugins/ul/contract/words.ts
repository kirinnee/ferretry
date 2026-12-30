import { z } from 'zod';

/**
 * A NAMESPACE is `{ kind, id }`: the place a list of words holds. A read walks an ordered list of namespaces, nearest first, and merges
 * them (the first that names a word keeps it). UL knows only these three; a later namespace (a bounded context, say) puts itself into
 * the same list, and nothing here says what it is called.
 */
export const WORD_SPACE_KINDS = ['item', 'topic', 'project'] as const;
export const WordSpaceKindSchema = z.enum(WORD_SPACE_KINDS);
export type WordSpaceKind = z.infer<typeof WordSpaceKindSchema>;

const IdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u, 'an id is letters, digits, - and _');

export const WordSpaceSchema = z.strictObject({ kind: WordSpaceKindSchema, id: IdSchema });
export type WordSpace = z.infer<typeof WordSpaceSchema>;

/**
 * What a page can show: an item, a topic, a task, a ferret's chat, or a project. The route is `/v1/ul/words/:kind/:id`.
 * item -> item, its topic, the project of its ferret. topic -> topic, the project of its lead. task -> its topic, its project.
 * ferret -> the project of its folder. project -> project.
 */
export const SHOWN_KINDS = ['item', 'topic', 'task', 'ferret', 'project'] as const;
export const ShownKindSchema = z.enum(SHOWN_KINDS);
export type ShownKind = z.infer<typeof ShownKindSchema>;

/** A text on a page: what it belongs to. */
export const ShownSubjectSchema = z.strictObject({ kind: ShownKindSchema, id: IdSchema });
export type ShownSubject = z.infer<typeof ShownSubjectSchema>;

/** Only an item's and a topic's words are written here; a project's are the repository's own `UL.yaml`. */
export const WRITABLE_KINDS = ['item', 'topic'] as const;
export const WritableKindSchema = z.enum(WRITABLE_KINDS);

/** As long as the prose engine draws a name whole (its label cap is 100), and a meaning is cut at 600. */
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

/** The words that hold in one namespace, whole: `state/ul/words/<kind>-<id>.json`. Only an item's and a topic's are stored. */
export const WordsFileSchema = z.strictObject({
  format: z.literal(1),
  words: z.array(WordSchema).max(MAX_SPACE_WORDS),
});
export type WordsFile = z.infer<typeof WordsFileSchema>;

/**
 * A word as a page draws it: `aliases` hold its plurals too, and `from` says which namespace it comes from. `space` is the name of the
 * part of the project the word is the language of ('Orders'); `from` is then still 'project', so a page that does not know the key
 * says "From the project".
 */
export const ShownWordSchema = z.object({
  term: z.string(),
  aliases: z.array(z.string()).optional(),
  meaning: z.string(),
  from: WordSpaceKindSchema,
  space: z.string().min(1).max(100).optional(),
});
export type ShownWord = z.infer<typeof ShownWordSchema>;

export const ShownWordsSchema = z.object({ words: z.array(ShownWordSchema) });

/** Words to explain (a word already there gets the new meaning) and words to take off, by name in any case. */
export const WordsChangeSchema = z.strictObject({
  set: z.array(WordSchema).max(MAX_SPACE_WORDS).default([]),
  remove: z.array(z.string().max(MAX_WORD_LENGTH)).max(MAX_SPACE_WORDS).default([]),
});
export type WordsChange = z.infer<typeof WordsChangeSchema>;
