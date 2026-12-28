/**
 * What a read of a configuration file SHOWS (cfg-leak, CFG-LEAK-R, S6 "no route, command or API returns a secret
 * value"). Both doors that return a file's text — `GET /v1/config/file` and the agent's `config_read` — ask this one
 * function, so the same text is shown to every caller: a ferret's token, a `--limited` device, the owner's paired
 * device and the host admin alike. WHO may read a file is Gate's answer; WHAT a read shows is the kernel's, and it has
 * no "raw" class: the owner at the machine reads the raw file with their editor.
 *
 * - A text that holds a raw secret, or is over the cap, or that no mask can prove safe, is WITHHELD whole.
 * - Any other text is shown with each value that a credential name, a token shape or the settings masking rule
 *   (`hiddenValue`: a key-like run, a sealed field's value) marks cut to `‹hidden›`: per part,
 *   value only (a flag's spelling, a key's name, a URL's user and host stay). The words are cut by the one word cutter,
 *   `@ferretry/std/credential-words` ({@link shownWord}); the rest of the text is rebuilt by `editConfigText`, which sets only the
 *   scalars that changed: every comment, the key order and the block layout stay, and the YAML library's round trip
 *   normalises the spacing of a flow list and before a trailing comment. A text with nothing to hide is returned as it
 *   is, byte for byte.
 * - The mask is never written back: a write that holds more `‹hidden›` than the file on disk is refused
 *   (`judgeWrite` in `service.ts`).
 *
 * Pure.
 */
import { configTextTooLarge, editConfigText, readConfigText } from '@ferretry/std/yaml';
import { checkReadConfigText, type ConfigIssue, MAX_CONFIG_ISSUES, moreIssues } from './check.ts';
import type { AnyConfigDef as ConfigDef } from './claims.ts';
import {
  findFlagSecrets,
  findKeysBesideWords,
  hiddenValue,
  HIDDEN_VALUE_TEXT,
  looksSecretShown,
  mapEntryRanges,
  rawTextHoldsSecret,
  rawTextMayHold,
  shownWord,
  shownWords,
  unnamedRanges,
} from '@ferretry/std/credential-words';

/** Why a text is not shown at all. */
export type WithheldReason = 'raw_secret' | 'too_large' | 'unmaskable' | 'unparsed';

export type ShownConfigText =
  /** The text as it may be shown; `hidden` is where a value was cut (the line in the SHOWN text), one per scalar. */
  | { readonly kind: 'shown'; readonly text: string; readonly hidden: readonly { readonly line: number }[] }
  | { readonly kind: 'withheld'; readonly reason: WithheldReason };

/** Why, as the half sentence both doors say after "its text is not shown because". */
export const WITHHELD_WORDS: Readonly<Record<WithheldReason, string>> = {
  raw_secret: 'it holds a raw secret, which the owner must move into the secret store',
  too_large: 'it is larger than a configuration file may be',
  unmaskable:
    'a value in it could not be hidden safely, so none of the file is shown; move that value into the secret store and write its ${secret:NAME} pointer in its place',
  unparsed:
    'the file does not parse as YAML, so the app cannot tell which values to hide; fix the YAML on disk, at the machine',
};

/** What `config_read` adds to its summary when it hid values: how many, and that they stay unless the edit changes them. */
export const hiddenCountWords = (count: number): string =>
  count === 1
    ? `1 value in it is hidden (${HIDDEN_VALUE_TEXT}) and stays as it is unless your edit changes it`
    : `${String(count)} values in it are hidden (${HIDDEN_VALUE_TEXT}) and stay as they are unless your edit changes them`;

/** What the route answers in place of a withheld text: one comment line, so a save of it is refused and never wipes the file. */
export const withheldComment = (reason: WithheldReason): string =>
  `# ${HIDDEN_VALUE_TEXT}: the text of this file is not shown because ${WITHHELD_WORDS[reason]}; edit it at the machine\n`;

/** The one error issue that says the same, beside a withheld text. */
export const withheldIssue = (path: string, reason: WithheldReason): ConfigIssue => ({
  path,
  severity: 'error',
  message: `the text of this file is not shown because ${WITHHELD_WORDS[reason]}`,
  fix: 'edit the file at the machine',
});

/**
 * One warning per hidden value, at its line, capped like every answer's problems (the rest counted in one sentence).
 * Never the value, and never anything from around it.
 */
export function hiddenValueIssues(
  path: string,
  hidden: readonly { readonly line: number }[],
  binary: string,
): readonly ConfigIssue[] {
  const listed = hidden.slice(0, MAX_CONFIG_ISSUES).map(
    ({ line }): ConfigIssue => ({
      path,
      line,
      column: 1,
      severity: 'warning',
      message: `a value on this line is hidden from every device and agent (${HIDDEN_VALUE_TEXT}); it is kept as it is unless you change it here`,
      fix: `${binary} secret set NAME, then write \${secret:NAME} in its place — or edit the file at the machine`,
    }),
  );
  return hidden.length > listed.length ? [...listed, moreIssues(path, hidden.length - listed.length)] : listed;
}

/** A string that holds white space. */
const HAS_BLANK = /\s/u;

/** A run of white space, kept by a split. */
const BLANK_RUN = /(\s+)/u;

/** The shortest cut part searched for in the shown text: a shorter one would match everywhere. */
const MIN_SEARCHED_LENGTH = 8;

/** The most distinct cut parts searched for; more than this is withheld, so the search stays bounded. */
const MAX_SEARCHED_PARTS = 100;

/** A cut scalar: where it is, what it was and what it is shown as. */
interface Cut {
  readonly path: readonly (string | number)[];
  readonly original: string;
  readonly shown: string;
  /** What the word cutter alone made of it, before the one predicate cut more: the parts IT removed are searched for too. */
  readonly cutter: string;
}

/**
 * A word judged with the word before it and, with blanks in it, also as the command line its own words make: a list
 * item `sh -c "srv --token v"` hides `v` as the same words outside a list do (every pair the write rule finds is cut).
 */
function shownItem(value: string, before: string | undefined): string {
  const whole = shownWord(value, before).text;
  if (!HAS_BLANK.test(whole)) return whole;
  const parts = whole.split(BLANK_RUN);
  const words = shownWords(parts.filter((_, index) => index % 2 === 0));
  return parts.map((part, index) => (index % 2 === 0 ? (words[index / 2]?.text ?? part) : part)).join('');
}

/**
 * A string outside a list: cut whole under a secret name, else read as a word and, with blanks in it, as a command line.
 * No value is spared for LOOKING like a secret's name (`API_KEY: FIXTUREKEY`): nothing in a file says a literal is a
 * name and not a value, and a pointer is already spared by its own shape (`${secret:NAME}`).
 */
function shownCutter(value: string, key: string | undefined): string {
  if (key !== undefined && looksSecretShown(key, value)) return HIDDEN_VALUE_TEXT;
  // The value of a map entry the word names (`Authorization: Bearer …`): the key goes, the scheme word stays.
  const [entry] = key === undefined ? [] : mapEntryRanges(key, value);
  const cut = entry === undefined ? value : `${value.slice(0, entry[0])}${HIDDEN_VALUE_TEXT}${value.slice(entry[1])}`;
  return shownItem(cut, undefined);
}

/**
 * A word the cutter left whole, judged by THE ONE predicate ({@link hiddenValue}: the name rule, the sealed-field rule, the
 * key-like run, list nesting) so a door shows what every settings entry shows. What the cutter already cut is judged as it
 * now reads, so a flag's value goes and its spelling stays. This door reads a bare 40/64-hex and a name that reads as
 * words (`show`), as it always did: they are no credential and a file that names a commit or a package stays readable.
 * In a text with blanks (an instruction, a note) only the run is cut, never the words around it.
 */
function stillHidden(shown: string, key: string | undefined): string {
  if (shown === HIDDEN_VALUE_TEXT || !hiddenValue(key ?? '', shown, 'config')) return shown;
  const runs = HAS_BLANK.test(shown) ? unnamedRanges(shown, 'config') : [];
  if (runs.length === 0) return HIDDEN_VALUE_TEXT;
  let out = '';
  let at = 0;
  for (const { start, end } of runs) {
    out += shown.slice(at, start) + HIDDEN_VALUE_TEXT;
    at = end;
  }
  out += shown.slice(at);
  // The rule may hide the text for a reason other than the run (a private key block, a sealed field with a blank): what the
  // cut leaves is asked once more, and a text the rule still hides is hidden whole.
  return hiddenValue(key ?? '', out, 'config') ? HIDDEN_VALUE_TEXT : out;
}

/** A scalar as the words a mask judges: a string, or a number as it is written (`DB_PASSWORD: 93817263540`). */
const scalarText = (node: unknown): string | undefined =>
  typeof node === 'string' ? node : typeof node === 'number' || typeof node === 'bigint' ? String(node) : undefined;

/**
 * The value with every string as it may be shown, and the scalars that changed. `judged: false` leaves out the one
 * predicate: the tree the word cutter ALONE makes, which the two nets under the mask read as well.
 */
function maskedValue(value: unknown, judged: boolean): { readonly value: unknown; readonly cuts: readonly Cut[] } {
  const judge = (cutter: string, key: string | undefined): string => (judged ? stillHidden(cutter, key) : cutter);
  const cuts: Cut[] = [];
  const record = (
    path: readonly (string | number)[],
    original: string,
    made: { readonly shown: string; readonly cutter: string },
  ): string => {
    if (made.shown !== original) cuts.push({ path, original, shown: made.shown, cutter: made.cutter });
    return made.shown;
  };
  const walk = (node: unknown, path: readonly (string | number)[]): unknown => {
    const key = path.findLast(part => typeof part === 'string');
    const text = scalarText(node);
    if (text !== undefined) {
      const cutter = shownCutter(text, key);
      const shown = cutter === HIDDEN_VALUE_TEXT ? cutter : judge(cutter, key);
      return shown === text ? node : record(path, text, { shown, cutter });
    }
    if (Array.isArray(node)) {
      // A list of strings is read as a command line: each word is judged with the word before it.
      return node.map((item: unknown, index) => {
        const here = [...path, index];
        const word = scalarText(item);
        if (word === undefined) return walk(item, here);
        const secretKey = key !== undefined && looksSecretShown(key, word);
        const cutter = secretKey ? HIDDEN_VALUE_TEXT : shownItem(word, scalarText(node[index - 1]));
        const shown = secretKey ? HIDDEN_VALUE_TEXT : judge(cutter, key);
        return shown === word ? item : record(here, word, { shown, cutter });
      });
    }
    if (node !== null && typeof node === 'object')
      return Object.fromEntries(Object.entries(node).map(([name, item]) => [name, walk(item, [...path, name])]));
    return node;
  };
  const masked = walk(value, []);
  return { value: masked, cuts };
}

/**
 * What `original` lost to `shown`: the text between its `‹hidden›` marks, read back by the pieces that stay. The pieces
 * are in the original in order, so each is found after the one before; the last is anchored at the end.
 */
function removedParts(original: string, shown: string): readonly string[] {
  const pieces = shown.split(HIDDEN_VALUE_TEXT);
  const parts: string[] = [];
  let at = (pieces[0] ?? '').length;
  pieces.slice(1).forEach((piece, index, rest) => {
    const end = index === rest.length - 1 ? original.length - piece.length : original.indexOf(piece, at);
    parts.push(original.slice(at, end));
    at = end + piece.length;
  });
  return parts;
}

/** Every string a value holds, its keys included, apart from each other: the text as it reads, with nothing escaped. */
function stringsIn(value: unknown): string {
  const strings: string[] = [];
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const node = pending.pop();
    if (typeof node === 'string') strings.push(node);
    else if (node !== null && typeof node === 'object')
      for (const [name, item] of Object.entries(node)) {
        if (!Array.isArray(node)) strings.push(name);
        pending.push(item);
      }
  }
  return strings.join('\u0000');
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The text as a read of it may show it.
 *
 * 1. Over the cap: withheld, unread. 2. It fails its check because it holds a raw secret, or its def is credential
 * records, or it does not parse and its raw text holds a secret: withheld. A text that
 * does not parse and holds a word the cutter would cut, or a credential after a secret-named key, is withheld too
 * (`unparsed`); any other text that does not parse is shown as it is. 3. Otherwise each string is cut where it
 * looks like a credential, and the text is rebuilt around the cut values. 4. If any cut part is still anywhere in the
 * shown text (an alias, a comment, a quoting quirk), or in a string it means (where no quote or escape breaks it up), the
 * text is withheld too: a mask that may have missed something
 * shows nothing at all.
 */
export function shownConfigText(def: ConfigDef, path: string, text: string, binary: string): ShownConfigText {
  if (configTextTooLarge(text)) return { kind: 'withheld', reason: 'too_large' };
  // One parse: the check and the mask read the same text, whether it passes its check or not.
  const read = readConfigText(text);
  const checked = checkReadConfigText(def, path, text, binary, read);
  if (
    !checked.ok &&
    (checked.reason === 'raw_secret' ||
      // A def of credential records never shows the text of a file that fails its check, whatever the reason: no check of
      // such a file can vouch that its text holds no secret. Any other def shows a failing file unless it does not parse
      // and its raw text holds a secret.
      def.credentialRecords === true ||
      (checked.reason === 'yaml' && rawTextHoldsSecret(text)))
  )
    return { kind: 'withheld', reason: 'raw_secret' };
  // A text that does not parse cannot be cut and rebuilt: it is shown only when no word in it looks like a credential.
  if (!read.ok)
    return rawTextMayHold(text) ? { kind: 'withheld', reason: 'unparsed' } : { kind: 'shown', text, hidden: [] };
  const written = read.read.value;
  const { value, cuts } = maskedValue(written, true);
  // The tree the word cutter alone makes: both nets below read it as well, so a rule that cuts MORE can never make a net weaker.
  const cutterTree = maskedValue(written, false).value;
  // What the write rule calls a raw flag secret is never shown (every W finding is under the read mask): a text whose
  // mask leaves one is withheld whole, the safe answer, until the cutter learns that name. `‹hidden›` is 8 characters of
  // no entropy, so a cut word never trips it.
  if (
    findFlagSecrets(value).length > 0 ||
    findFlagSecrets(cutterTree).length > 0 ||
    findKeysBesideWords(value).length > 0 ||
    findKeysBesideWords(cutterTree).length > 0
  )
    return { kind: 'withheld', reason: 'unmaskable' };
  if (cuts.length === 0) return { kind: 'shown', text, hidden: [] };
  if (!isPlainObject(value)) return { kind: 'withheld', reason: 'unmaskable' };
  let shown: string;
  try {
    shown = editConfigText(text, value, written, undefined);
  } catch {
    // A text the editor cannot write (aliases nested past every bound) cannot be shown without what it hides.
    return { kind: 'withheld', reason: 'unmaskable' };
  }
  const searchable = (parts: readonly string[]): Set<string> =>
    new Set(parts.filter(part => part.length >= MIN_SEARCHED_LENGTH && !part.includes(HIDDEN_VALUE_TEXT)));
  // What the word cutter cut is searched in the shown text and in the cutter's own tree (as before the one predicate
  // cut more); what the shown text lost in all is searched in the shown text and in its own tree.
  const byCutter = searchable(cuts.flatMap(cut => removedParts(cut.original, cut.cutter)));
  const byAll = searchable(cuts.flatMap(cut => removedParts(cut.original, cut.shown)));
  const meantByCutter = stringsIn(cutterTree);
  const meant = stringsIn(value);
  if (
    new Set([...byCutter, ...byAll]).size > MAX_SEARCHED_PARTS ||
    [...byCutter].some(part => shown.includes(part) || meantByCutter.includes(part)) ||
    [...byAll].some(part => shown.includes(part) || meant.includes(part))
  )
    return { kind: 'withheld', reason: 'unmaskable' };
  const located = readConfigText(shown);
  return {
    kind: 'shown',
    text: shown,
    hidden: cuts.map(cut => ({ line: (located.ok ? located.read.locate(cut.path)?.line : undefined) ?? 1 })),
  };
}

/** The parts of a document's texts that the app hides when it shows the file: the ONE mask, read back (`held-for-agents.ts`). */
export const hiddenParts = (value: unknown): readonly string[] =>
  maskedValue(value, true)
    .cuts.flatMap(cut => removedParts(cut.original, cut.shown))
    .filter(part => part !== '');
