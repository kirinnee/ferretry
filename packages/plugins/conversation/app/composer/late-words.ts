/**
 * THE WORDS KEPT FOR A SCOPE WHILE ITS BOX HAS HAD NO FIRST ANSWER FROM THE MACHINE (`keep-words.ts` writes them, the box and its shared draft read
 * them): apart from both so that neither imports the other.
 */

/** The words kept for a scope, and the text of the box when they were put there (what is not the person's yet). */
export interface Late {
  words: string;
  /** What stood in the scope's unsent words before the first of the kept words was put behind it. */
  before: string;
  /** The words were kept to stand on their own lines (see `keepWords`), also when put behind an older draft. */
  apart?: boolean;
  /** The text the box showed with the words in it, once known: a different text before the machine's answer is the person's edit. */
  shown: string | undefined;
}

export const late = new Map<string, Late>();

/** What stood in the scope's unsent words before the words kept for it, while its box has not had its first answer yet (undefined: none kept). */
export const textBeforeLateWords = (key: string): string | undefined => late.get(key)?.before;

/** The box of this scope took up the copy that holds the kept words: the machine gets them with it, and nothing remains to add. */
export const forgetLateWords = (key: string): void => {
  late.delete(key);
};
