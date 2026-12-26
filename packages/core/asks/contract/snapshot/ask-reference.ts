/**
 * How an ask (an agenda item, `A3`) is cited in text: the ONE place the attention sigil is spelled.
 *
 * `^A3`. Not `!A3`: a line that starts with `!` is a shell command in Claude Code and Codex, which has
 * swallowed a reference before. Every emitter formats through {@link askReference}; the reference grammar
 * (`packages/app/src/references/grammar.ts`, docs/reference-standard.md) imports the same constants.
 */

/** The only sigil: `^A3`. `!A3` and `?A3` are no reference any more (old texts keep them as plain words). */
export const ASK_REFERENCE_SIGIL = '^';

/** `A3` → `^A3`. */
export const askReference = (id: string): string => `${ASK_REFERENCE_SIGIL}${id}`;

/** A regex character class (for the `u` flag) matching the sigil: what a READER accepts. Writers use {@link askReference}. */
export const ASK_REFERENCE_SIGIL_CLASS = `[${ASK_REFERENCE_SIGIL.replace(/[\\\]^-]/gu, '\\$&')}]`;

const LEADING_SIGIL = new RegExp(`^${ASK_REFERENCE_SIGIL_CLASS}`, 'u');

/** What a person typed as an ask id, minus its sigil: `^A3` and `A3` read as `A3`; `!A3` and `?A3` stay as typed (and fail as ids). */
export const stripAskReferenceSigil = (value: string): string => value.trim().replace(LEADING_SIGIL, '');
