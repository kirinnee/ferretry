/**
 * What a def holds for an AGENT (`heldForAgents`), as the sentences the owner reads: the ONE place the rule's words pass
 * through the kernel's own masking before they leave the daemon (the held list, the agent's answer, the Request, the file view).
 * A def says each hold twice: `words` (the program, its arguments, an address: what will start) and `plain` (the program
 * and nothing else). A `words` that the kernel's rule for text that may hold a credential does not clear is replaced by
 * `plain` and the file, so an owner is always told which program and which file, and never shown a value that might be a key.
 * No format check of its own: `rawTextHoldsSecret` and `hiddenValue` are the rules every other held sentence passes.
 *
 * ONE more rule lives here, because a command is what this carries into those rules: the shared rule goes by a value's LENGTH
 * and look, so a key of 16 to 28 mixed characters after `Authorization: Bearer` would pass it. So a VALUE that stands after a
 * credential WORD (Authorization, Bearer, Basic, an api-key, token, secret or password name followed by `=` or `:`, a flag
 * of that name, `-u name:`, `NAME_TOKEN=` before a command) is hidden whatever it looks like, and the sentence says a value is
 * hidden. The other side is as strict: a value is hidden only when it is plain key letters; anything else in its place (a
 * substitution, a backtick, a semicolon, a pipe, an ampersand, a quote) is NOT hidden as a key, so a command cannot pass for a
 * key: the whole sentence falls back to the program and the file.
 */
import { hiddenValue, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import { type HeldWords, judgeHeldForAgents } from '../../contract/define.ts';
import { hiddenParts } from './shown-text.ts';

/** Whether the kernel's rule lets a text be shown: no key-shaped line, nothing a hidden-value rule hides. */
const clear = (text: string): boolean => {
  // Our own curved quotes around a command are taken apart first: a command never holds one (it was made plain before), and
  // glued to the end of a secret's name they would read as text glued to a secret.
  const judged = text.replace(/[“”]/gu, ' ');
  return !rawTextHoldsSecret(judged) && !hiddenValue('', judged, 'words');
};

/**
 * The words a held sentence carries when something stands where a key should be and is not one. A sentence that says them
 * has NO Allow (`cannotBeAllowed`): the owner reads the file and, to use it, discards the hold and adds it themselves, the
 * one way that needs no one to have shown them the text.
 */
const CANNOT_ALLOW = 'you cannot allow it here';
export const cannotBeAllowed = (sentence: string): boolean => sentence.includes(CANNOT_ALLOW);

/** What a hidden value reads as. */
const HIDDEN = '••••';
/**
 * A value that may be hidden as a key: plain key letters only, and short enough to be one. A dot or a slash is NOT a key
 * letter (an address, a path or a program file name stands there), except in a signed token, which starts `eyJ` and holds
 * dots. Hiding is only ever of a value, so a ferret cannot put a program, an address or a path behind a credential word to
 * keep it off the owner's screen: what is not plainly a key makes the whole sentence fall back to the program and the file.
 */
const KEY_LETTERS = /^[A-Za-z0-9_~+=-]+$/u;
const SIGNED_TOKEN = /^eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,2}$/u;
const MAX_KEY = 200;
const plainKey = (value: string): boolean =>
  value.length <= MAX_KEY && (KEY_LETTERS.test(value) || SIGNED_TOKEN.test(value));
/** One value after a credential word: a quoted text or a run up to a blank or a quote. */
const VALUE = '(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'“”]+))';
/**
 * The credential words. A short word that sits inside other words (key, auth, pass, credential) counts only after a
 * non-letter or at the start of a name (`monkey`, `--author`, `--keyserver` are not names, `GIT_ASKPASS` is not `PASS`); a long
 * word (password, passwd, passphrase, token, secret, apikey) counts when the name ENDS in it, glued or not (`PGPASSWORD`,
 * `accessToken`, `GITHUBTOKEN`); `SSHPASS` and `MYSQL_PWD` are names as a whole. A name with something after the word
 * (`credential.helper`, `--password-command`) names a program or a place and is shown as written.
 */
const SHORT_WORDS = 'api[-_]?key|x-api-key|key|auth(?:orization)?|pass|credential|sshpass|mysql_pwd';
const LONG_WORDS = 'password|passwd|passphrase|token|secret|apikey';
const CREDENTIAL_NAME = `(?:(?<![A-Za-z0-9])(?:${SHORT_WORDS})|(?:${LONG_WORDS}))`;
const MAX_JUDGED = 2000;
/**
 * A character a card cannot show: a control (but not a tab or a line break), an invisible or direction-changing format
 * character (U+200B, U+202E…), a line or paragraph separator. A command that holds one reads differently from what it runs, so it is
 * shown as its program and the file and has no Allow. (`hasHidden` of the bash dialog says the same of a shell command.)
 */
// Also the blanks that draw nothing or look like a space (U+3164, U+2800, U+115F, U+1160, U+FFA0, the no-break and wide spaces).
const HIDDEN_CHARACTER =
  /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u00A0\u115F\u1160\u2000-\u200A\u202F\u205F\u2800\u3000\u3164\uFFA0]/u;
/**
 * A value that is only the NAME of a secret (`${secret:NAME}`, `${NAME}`, `$NAME`) is the safe way to write a credential:
 * nothing to hide, shown as written. Anything glued to it, a substitution `$(…)`, a default `${X:-…}` or a backtick is not.
 */
const SECRET_NAME = /^\$(?:\{(?:secret:)?[\w.-]+\}|\w+)$/u;
/** Each rule: the text that stays (group 1) and the value that goes (groups 2 to 4). Order matters: a scheme word first. */
const CREDENTIAL_RULES: readonly RegExp[] = [
  new RegExp(`((?<![-\\w])(?:Bearer|Basic)\\s+)${VALUE}`, 'giu'),
  new RegExp(`(--?[\\w.-]{0,64}?${CREDENTIAL_NAME}\\s+)${VALUE}`, 'giu'),
  new RegExp(
    `((?<!\\$\\{)${CREDENTIAL_NAME}(?:(?:"\\])?=|\\\\{0,3}"?\\s{0,3}:\\s{0,3}))(?!(?:Bearer|Basic|Token)\\b|"(?:Bearer|Basic)\\s|••••)${VALUE}`,
    'giu',
  ),
  new RegExp(`(\\s-u\\s+[^\\s:"'“”]+:)${VALUE}`, 'gu'),
];

/**
 * `text` with every value after a credential word hidden, or `undefined` when a value stands there that is not plain key
 * letters (then nothing is hidden and the caller falls back to the plain words). `hidden` says whether anything was hidden.
 */
export function hideCredentialValues(text: string): { readonly text: string; readonly hidden: boolean } | undefined {
  if (text.length > MAX_JUDGED || HIDDEN_CHARACTER.test(text)) return undefined;
  let unsafe = false;
  let hidden = false;
  let out = text;
  for (const rule of CREDENTIAL_RULES) {
    out = out.replace(rule, (whole: string, keep: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      if (value === HIDDEN) return whole;
      // Only the NAME of a secret stands as written.
      if (SECRET_NAME.test(value)) return whole;
      // Only a plain key is hidden; what is not one is never passed off as one. A hidden value has no Allow (see the sentence).
      if (!plainKey(value)) {
        unsafe = true;
        return whole;
      }
      hidden = true;
      return `${keep}${dq !== undefined ? '"' : sq !== undefined ? "'" : ''}${HIDDEN}${dq !== undefined ? '"' : sq !== undefined ? "'" : ''}`;
    });
  }
  return unsafe ? undefined : { text: out, hidden };
}

/**
 * One changed setting as a line a person reads before a yes, or `undefined` when it cannot be shown WHOLE: too long, a character no card
 * shows, or a value that stands where a key would (hidden by its key's name, by its look, or by the file's own masking). `hides` is what the
 * app hides of the document it stands in.
 */
export function showableSetting(key: string, value: string, hides: readonly string[]): string | undefined {
  const line = `${key}: ${value}`;
  const read = hideCredentialValues(line);
  if (read === undefined || read.hidden || !clear(line)) return undefined;
  return hides.some(part => part !== '' && value.includes(part)) ? undefined : value;
}

/** The fallback when not even the plain words are clear: a whole sentence with the file, never a value. */
const fileOnly = (path: string): string =>
  `A program or address in ${path} cannot be shown safely, so ${CANNOT_ALLOW}. Open the file and add it yourself.`;

/** A curved quote, which a command on the card turns into a plain one. */
const CURVED = /[“”]/gu;

/**
 * What the app hides of this document, in every form a sentence may carry it: as it is, as JSON writes it (an argument with a
 * blank or a quote is quoted that way), and with its curved quotes made plain (as a command on the card shows them).
 */
const hiddenInFile = (value: unknown): readonly string[] =>
  hiddenParts(value).flatMap(text => {
    const plainQuotes = text.replace(CURVED, '"');
    return [text, JSON.stringify(text).slice(1, -1), plainQuotes, JSON.stringify(plainQuotes).slice(1, -1)];
  });

/** The shortest end of a hidden part that counts as standing on a card: a rule that hid only the start of a value leaves its end. */
const LEFT_OVER = 4;

/**
 * Whether a hidden part of the file stands on the card, whole OR as the end of it that a rule which hid only the start of the
 * value left (a quote inside the value stops the rule: `pa"ss…` shows `••••"ss…`). Only a part the words carried is searched.
 */
function standsOn(card: string, words: string, part: string): boolean {
  if (part === '' || !words.includes(part)) return false;
  if (card.includes(part)) return true;
  for (let at = 1; at + LEFT_OVER <= part.length; at += 1) if (card.includes(part.slice(at))) return true;
  return false;
}

/** One def's holds for one edit, as safe sentences; empty when the def holds nothing. */
export function heldForAgentsSentences(
  def: { heldForAgents?(before: unknown, after: unknown): readonly HeldWords[] },
  path: string,
  before: unknown,
  after: unknown,
): readonly string[] {
  // A value the app's own reading of a file hides (by its key's name) stands in no sentence, the new one and the old one alike.
  const secrets = [...hiddenInFile(before), ...hiddenInFile(after)];
  return judgeHeldForAgents(def, before, after).map(({ words, plain }) => {
    const read = hideCredentialValues(words);
    // Words that were CUT (they say they cannot be allowed) are not shown at all when the document holds anything the app hides:
    // a value across the cut would stand on the card in part, and no search for the whole of it finds that.
    const cut = secrets.length > 0 && cannotBeAllowed(words);
    const hiding =
      read !== undefined && !cut && !secrets.some(text => standsOn(read.text, words, text)) ? read : undefined;
    // Something that is not plainly a key stands after a credential word: never passed off as one, and never allowed here.
    if (hiding === undefined)
      return clear(plain)
        ? `${plain} (this cannot be shown safely, so ${CANNOT_ALLOW}. Open ${path} and add it yourself, or discard this and add it in the app or with fy.)`
        : fileOnly(path);
    // WHAT HIDES A VALUE HAS NO ALLOW (adara): what an unknown program does with a hidden value nobody can know (it can be the
    // package, the script or the address that runs). Two kinds of card only: all shown, or no Allow. The honest way to write a
    // credential, the NAME of a secret, hides nothing and keeps its Allow.
    const shown = hiding.hidden
      ? `${hiding.text} (a value is hidden. This holds something that looks like a key, so ${CANNOT_ALLOW}. Store the key with \`fy secret set NAME\` and write \${secret:NAME} instead. Or open ${path} and add it yourself.)`
      : hiding.text;
    if (clear(hiding.text)) return shown;
    // What is shown does not clear: the program and the file, and no Allow, never a sentence that hides something and asks.
    return clear(plain)
      ? `${plain} (this cannot be shown safely, so ${CANNOT_ALLOW}. Open ${path} and add it yourself, or discard this and add it in the app or with fy.)`
      : fileOnly(path);
  });
}
