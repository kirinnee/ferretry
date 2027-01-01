import { HIDDEN_VALUE_TEXT, hiddenValue, rawTextHoldsSecret, shownWords } from '@ferretry/std/credential-words';

/**
 * The words of a command as the list keeps them: what looks like a key or a password is not written down. The cutter reads each word with the
 * one before it, and what it showed is judged once more, whole. A password that looks like an ordinary word can not be told from one, and the
 * page says so.
 */
export const writtenWords = (argv: readonly string[]): string[] =>
  shownWords(argv).map(({ text }) =>
    hiddenValue('', text, 'words') || rawTextHoldsSecret(text) ? HIDDEN_VALUE_TEXT : text,
  );

/** `${secret:NAME}` is filled in on this computer only. */
const PLACE = /\$\{secret:[^}]*\}/u;
export const holdsPlace = (argv: readonly string[]): boolean => argv.some(word => PLACE.test(word));
