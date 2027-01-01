import { hiddenValue, rawTextHoldsSecret } from '@ferretry/std/credential-words';

/** The sentences a ferret and a person read, and the words of a command as they are written down. */

const HIDDEN = '(hidden)';
const NAMED = /^(-{0,2}[A-Za-z][\w.-]*)=(.*)$/su;
const FLAG = /^--?([A-Za-z][\w-]*)$/u;

/**
 * The words of a command as the list keeps them: what looks like a key or a password is not written down. A password that looks like an
 * ordinary word can not be told from one, and the page says so.
 */
export function shownWords(argv: readonly string[]): string[] {
  return argv.map((word, at) => {
    const [, name, value] = NAMED.exec(word) ?? [];
    if (name !== undefined && value !== undefined && hiddenValue(name.replace(/^-+/u, ''), value, 'words'))
      return `${name}=${HIDDEN}`;
    const before = FLAG.exec(argv[at - 1] ?? '')?.[1];
    if (before !== undefined && hiddenValue(before, word, 'words')) return HIDDEN;
    return rawTextHoldsSecret(word) ? HIDDEN : word;
  });
}

/** `${secret:NAME}` is filled in on this computer only. */
const PLACE = /\$\{secret:[^}]*\}/u;
export const holdsPlace = (argv: readonly string[]): boolean => argv.some(word => PLACE.test(word));
