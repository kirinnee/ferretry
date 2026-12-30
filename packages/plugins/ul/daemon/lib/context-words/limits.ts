/**
 * The bounds of a context's words. One place, so the reader, the merge and the
 * docs name the same numbers. They follow what a word may be today: a term is at
 * most 60 characters, its meaning at most 600, and a list holds at most 200.
 */
export const CONTEXT_WORD_LIMITS = {
  /** A file longer than this is not read at all. */
  fileBytes: 64 * 1024,
  /** Words kept from one file; the rest are left out. */
  perFile: 200,
  /** Words kept in the one merged list. */
  merged: 200,
  term: 60,
  /** The name of a namespace, as a file states it. */
  namespace: 200,
  meaning: 600,
  aliasesPerWord: 8,
} as const;

/** A word as the door draws it: the shape is the door's, not this reader's. */
export type ContextWord = {
  readonly term: string;
  readonly aliases?: readonly string[];
  readonly meaning: string;
  /** Where it comes from, said in small beside the meaning. */
  readonly from: string;
  /** The part of the project this word is the language of (`parts:` of a `UL.yaml`), as the file writes the name. */
  readonly space?: string;
};
