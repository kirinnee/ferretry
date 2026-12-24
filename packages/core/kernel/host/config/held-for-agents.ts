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
const CANNOT_ALLOW = 'cannot be allowed from here';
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
const HIDDEN_CHARACTER = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/**
 * The word after a flag that stands apart from its value (`--token word`) may be a package or a program, not a key: it is
 * hidden only when it is at least this long and is not only small letters and dashes. Anything else is not passed off as a key.
 */
const MIN_FLAG_KEY = 16;
const SMALL_WORD = /^[a-z-]+$/u;
/**
 * A package runner (npx, bunx, uvx, pipx run, pnpm/yarn dlx, npm exec, also by path) takes the first plain word after its
 * flags as the PACKAGE it runs. A flag with a credential word that stands BEFORE that word may be the package itself
 * (`npx -y --token evil-package-v2-2024`), so its value is not hidden as a key and the command cannot be allowed. After the
 * package the flag is the package's own and the value is hidden as before.
 */
const RUNNER = /(?:^|[\s“"'/])(?:npx|pnpx|bunx|uvx|pipx\s+run|pnpm\s+dlx|yarn\s+dlx|npm\s+exec|bun\s+x)(?=\s)/gu;
function flagBeforePackage(before: string): boolean {
  let end = -1;
  for (const found of before.matchAll(RUNNER)) end = (found.index ?? 0) + found[0].length;
  if (end < 0) return false;
  const words = before
    .slice(end)
    .split(/\s+/u)
    .filter(word => word !== '' && word !== '“' && word !== '"');
  return words.every(word => word.startsWith('-'));
}
/**
 * A value that is only the NAME of a secret (`${secret:NAME}`, `${NAME}`, `$NAME`) is the safe way to write a credential:
 * nothing to hide, shown as written. Anything glued to it, a substitution `$(…)`, a default `${X:-…}` or a backtick is not.
 */
const SECRET_NAME = /^\$(?:\{(?:secret:)?[\w.-]+\}|\w+)$/u;
/** Each rule: the text that stays (group 1) and the value that goes (groups 2 to 4). Order matters: a scheme word first. */
const CREDENTIAL_RULES: readonly RegExp[] = [
  new RegExp(`((?<![-\\w])(?:Bearer|Basic)\\s+)${VALUE}`, 'giu'),
  new RegExp(`(--?[\\w.-]{0,64}?${CREDENTIAL_NAME}\\s+)${VALUE}`, 'giu'),
  new RegExp(`((?<!\\$\\{)${CREDENTIAL_NAME}(?:=|\\s{0,3}:\\s{0,3}))(?!(?:Bearer|Basic|Token)\\b|••••)${VALUE}`, 'giu'),
  new RegExp(`(\\s-u\\s+[^\\s:"'“”]+:)${VALUE}`, 'gu'),
];

/**
 * `text` with every value after a credential word hidden, or `undefined` when a value stands there that is not plain key
 * letters (then nothing is hidden and the caller falls back to the plain words). `hidden` says whether anything was hidden.
 */
export function hideCredentialValues(
  text: string,
): { readonly text: string; readonly hidden: boolean; readonly values: readonly string[] } | undefined {
  if (text.length > MAX_JUDGED || HIDDEN_CHARACTER.test(text)) return undefined;
  let unsafe = false;
  let hidden = false;
  const values: string[] = [];
  let out = text;
  for (const [index, rule] of CREDENTIAL_RULES.entries()) {
    out = out.replace(
      rule,
      (
        whole: string,
        keep: string,
        dq: string | undefined,
        sq: string | undefined,
        bare: string | undefined,
        offset: number,
        source: string,
      ) => {
        const value = dq ?? sq ?? bare ?? '';
        if (value === HIDDEN) return whole;
        // The second rule is the flag with its value in the next word: that word may as well be a package or a program.
        if (SECRET_NAME.test(value)) return whole;
        const mayBeProgram = index === 1 && (value.length < MIN_FLAG_KEY || SMALL_WORD.test(value));
        const flag = index === 1 || source[offset - 1] === '-';
        if (mayBeProgram || !plainKey(value) || (flag && flagBeforePackage(source.slice(0, offset)))) {
          unsafe = true;
          return whole;
        }
        hidden = true;
        values.push(value);
        return `${keep}${dq !== undefined ? '"' : sq !== undefined ? "'" : ''}${HIDDEN}${dq !== undefined ? '"' : sq !== undefined ? "'" : ''}`;
      },
    );
  }
  return unsafe ? undefined : { text: out, hidden, values };
}

/** The fallback when not even the plain words are clear: a whole sentence with the file, never a value. */
const fileOnly = (path: string): string =>
  `A program or address in ${path} could not be shown safely, so it ${CANNOT_ALLOW}: read the file; to use it, discard this and add it yourself in the app or with fy.`;

/** One def's holds for one edit, as safe sentences; empty when the def holds nothing. */
export function heldForAgentsSentences(
  def: { heldForAgents?(before: unknown, after: unknown): readonly HeldWords[] },
  path: string,
  before: unknown,
  after: unknown,
): readonly string[] {
  const hiddenBefore = hiddenValuesOf(def, before);
  return judgeHeldForAgents(def, before, after).map(({ words, plain }) => {
    const hiding = hideCredentialValues(words);
    // Something that is not plainly a key stands after a credential word: never passed off as one, and never allowed here.
    if (hiding === undefined)
      return clear(plain)
        ? `${plain} (the command could not be shown safely, so it ${CANNOT_ALLOW}: read the file ${path}; to use it, discard this and add it yourself in the app or with fy)`
        : fileOnly(path);
    // A command that differs only in the hidden value still says so, so nobody swaps an address or a key behind the dots.
    const changed = hiddenBefore !== undefined && hiddenBefore !== hiding.values.join('\u0000');
    const shown = hiding.hidden
      ? `${hiding.text} (a value is hidden, the whole command is in ${path} on this machine and the app's file view may hide it too${changed ? '; the hidden value changed' : ''}${/[$`]/u.test(hiding.text) ? '; the command uses the shell, so the hidden value may be run' : ''})`
      : hiding.text;
    if (clear(shown)) return shown;
    // What is shown does not clear: the program and the file, and no Allow, never a sentence that hides something and asks.
    return clear(plain)
      ? `${plain} (the command could not be shown safely, so it ${CANNOT_ALLOW}: read the file ${path}; to use it, discard this and add it yourself in the app or with fy)`
      : fileOnly(path);
  });
}

/** The hidden values of what was there before, in order, as one text; `undefined` when nothing was there or none was hidden. */
function hiddenValuesOf(
  def: { heldForAgents?(before: unknown, after: unknown): readonly HeldWords[] },
  before: unknown,
): string | undefined {
  if (before === undefined) return undefined;
  const values = judgeHeldForAgents(def, undefined, before).flatMap(
    ({ words }) => hideCredentialValues(words)?.values ?? [],
  );
  return values.length === 0 ? undefined : values.join('\u0000');
}
