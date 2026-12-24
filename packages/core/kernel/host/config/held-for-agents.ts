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
const clear = (text: string): boolean => !rawTextHoldsSecret(text) && !hiddenValue('', text, 'words');

/** What a hidden value reads as. */
const HIDDEN = '••••';
/** A value that may be hidden as a key: plain key letters only. */
const KEY_LETTERS = /^[A-Za-z0-9._~+/=-]+$/u;
/** One value after a credential word: a quoted text or a run up to a blank or a quote. */
const VALUE = '(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'“”]+))';
const CREDENTIAL_NAME =
  '(?:api[-_]?key|apikey|x-api-key|token|secret|passw(?:or)?d|passwd|credential|auth(?:orization)?|key|pass)';
/** Each rule: the text that stays (group 1) and the value that goes (groups 2 to 4). Order matters: a scheme word first. */
const CREDENTIAL_RULES: readonly RegExp[] = [
  new RegExp(`(\\b(?:Bearer|Basic)\\s+)${VALUE}`, 'giu'),
  new RegExp(`(--?${CREDENTIAL_NAME}\\s+)${VALUE}`, 'giu'),
  new RegExp(
    `((?:--?)?[\\w.-]*${CREDENTIAL_NAME}[\\w.-]*\\s*[=:]\\s*)(?!(?:Bearer|Basic|Token)\\b|••••)${VALUE}`,
    'giu',
  ),
  new RegExp(`(\\s-u\\s+[^\\s:"'“”]+:)${VALUE}`, 'gu'),
];

/**
 * `text` with every value after a credential word hidden, or `undefined` when a value stands there that is not plain key
 * letters (then nothing is hidden and the caller falls back to the plain words). `hidden` says whether anything was hidden.
 */
export function hideCredentialValues(text: string): { readonly text: string; readonly hidden: boolean } | undefined {
  let unsafe = false;
  let hidden = false;
  let out = text;
  for (const rule of CREDENTIAL_RULES) {
    out = out.replace(rule, (whole: string, keep: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      if (value === HIDDEN) return whole;
      if (!KEY_LETTERS.test(value)) {
        unsafe = true;
        return whole;
      }
      hidden = true;
      return `${keep}${dq !== undefined ? '"' : sq !== undefined ? "'" : ''}${HIDDEN}${dq !== undefined ? '"' : sq !== undefined ? "'" : ''}`;
    });
  }
  return unsafe ? undefined : { text: out, hidden };
}

/** The fallback when not even the plain words are clear: a whole sentence with the file, never a value. */
const fileOnly = (path: string): string => `A program or address in ${path} could not be shown safely; see the file.`;

/** One def's holds for one edit, as safe sentences; empty when the def holds nothing. */
export function heldForAgentsSentences(
  def: { heldForAgents?(before: unknown, after: unknown): readonly HeldWords[] },
  path: string,
  before: unknown,
  after: unknown,
): readonly string[] {
  return judgeHeldForAgents(def, before, after).map(({ words, plain }) => {
    const hiding = hideCredentialValues(words);
    // A value that is not plain key letters stands after a credential word: it is never passed off as a key.
    if (hiding === undefined)
      return clear(plain) ? `${plain} (could not be shown safely; see the file ${path})` : fileOnly(path);
    const shown = hiding.hidden ? `${hiding.text} (a value is hidden, the whole command is in the file)` : hiding.text;
    if (clear(shown)) return shown;
    return clear(plain) ? `${plain} (file ${path})` : fileOnly(path);
  });
}
