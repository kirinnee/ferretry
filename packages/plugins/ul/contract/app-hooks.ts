/**
 * THE SHARED ACTION UL PROVIDES (`scripts/validate/app-hooks.ts`, S15): one provider, one reader, the shell's prose door. The door and
 * every page that shows a text name the hook and its shape and nothing else; no page, no plugin and no core package imports UL. With UL
 * off, paused, blocked or absent the shell has no hook and draws every text as it was: no request, no dotted word.
 *
 * `shown` says what a text belongs to (the nearest it names; the daemon walks the farther ones): an item, a topic, a task, a ferret's
 * chat. `stamp` changes when the text was rewritten (an item's version), so its words are read again.
 */
export const UL_WORDS_HOOK = 'ul.words' as const;

/** What a text on a page belongs to. Exactly one of `item`, `topic`, `task` and `ferret` is named. */
export interface UlShown {
  readonly item?: string;
  readonly topic?: string;
  readonly task?: string;
  readonly ferret?: string;
  readonly stamp?: string;
}

/** A word as the prose engine draws it: `from` is a sentence ("From the project"), not a kind. */
export interface UlTerm {
  readonly term: string;
  readonly aliases?: readonly string[];
  readonly meaning: string;
  readonly from: string;
}

export interface UlWordsValue {
  /** The words read so far for a text; none until the first read. Never reads. */
  read(shown: UlShown): readonly UlTerm[];
  /** Starts one read per open text (again when `stamp` or the words change) and says each change; the returned function stops it. */
  watch(shown: UlShown, changed: () => void): () => void;
}

export const UL_PROVIDED_APP_HOOKS = {
  [UL_WORDS_HOOK]: (value: unknown): value is UlWordsValue =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<Record<string, unknown>>).read === 'function' &&
    typeof (value as Partial<Record<string, unknown>>).watch === 'function',
} as const;
