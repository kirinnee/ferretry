/**
 * A KEY BESIDE ITS WORD: the value written after a credential's own word is judged by that word, not by how long or how
 * random the value looks. Five forms, in a command's text, an argument, an environment value, an address or a header:
 *
 * - `Authorization: Bearer <v>` (also `Basic`, `Token`),
 * - `X-Api-Key: <v>` and every header or key whose NAME ends in a credential word ({@link namesCredential}),
 * - `?token=<v>` / `&api_key=<v>` in an address,
 * - `-u name:<v>` (`--user`) of a program that takes a password there (curl, wget, httpie),
 * - `NAME_TOKEN=<v>` (`NAME_SECRET`, `NAME_PASSWORD`, `NAME_KEY`).
 *
 * THE ONE RULE. {@link keyBesideWordRanges} says where such a value is in a text; the write rule for a NEW write
 * ({@link findKeysBesideWords}) and the read mask (`shownWordWith`, in `words.ts`) both ask it, so a value one refuses is
 * a value the other hides. It is deliberately NOT part of {@link findFlagSecrets} or {@link looksLikeRawSecret}: those are
 * asked of files already in effect, at launch and on load, and must keep answering what they always did. This one is asked
 * only of a text that is about to be written or shown.
 *
 * WHAT IS A KEY after its word ({@link isKeyValue}): at least {@link KEY_MIN_LENGTH} characters of plain key letters
 * (`A-Z a-z 0-9 _ ~ + / = . -`), holding a digit or both cases, that is no pointer (`${secret:NAME}`, `$NAME`), no path or
 * address, no placeholder (`YOUR_KEY`, `xxxx`, `<token>`) and no word of prose (`optional`, `generated-on-first-start`).
 * A value with anything else in it (`$(`, a backtick, `;`, `|`, `&`, `<`, `>`, a brace, a star) is NEVER judged a key, so
 * the mask can never be used to hide code behind a credential word.
 *
 * A quote around a value is not part of it: `Authorization: "Bearer <v>"` and `-H 'X-Api-Key: <v>'` hold the key between
 * the quote marks.
 *
 * Linear: one global pattern, whose name is at most 64 characters after a boundary and whose blanks are one run, and a
 * hand-written walk for the value, each character looked at a bounded number of times. Pure.
 */
import { namesCredential } from './credential-name.ts';

/**
 * The shortest value called a key after its word. 8 is the secret store's own floor (`MIN_SECRET_VALUE_LENGTH`); prose
 * that sits beside these words ("optional", "disabled", "required") is 8 to 11 letters, and the corpus has no key under 12.
 */
export const KEY_MIN_LENGTH = 12;

/** The longest value read: a longer run is read no further and is no key (a key is never this long). */
const MAX_VALUE = 4096;

/** A range of a text, end exclusive. */
export type ValueRange = readonly [from: number, to: number];

/** Plain key letters: what a key is made of. Anything else makes the run no key (and never hidden as one). */
const KEY_LETTERS = /^[A-Za-z0-9_~+/=.-]+$/u;

/** A path or an address: where a secret is, not one. */
const PLACE = /^(?:[a-z][a-z0-9+.-]*:\/\/|[/~.])/iu;

/** The first word of a placeholder, and a placeholder's last word. */
const PLACEHOLDER_START =
  /^(?:your|my|the|replace|insert|change|example|sample|dummy|fake|test|todo|token|secret|key|xxx)/iu;
const PLACEHOLDER_END = /(?:here|goes_here|placeholder|example)$/iu;

/** A run of one character, a run of digits and separators, and a name of hump words (`getAccessToken`). */
const ONE_CHARACTER = /^(.)\1*$/u;
const DIGITS_ONLY = /^[\d.,_/=~+-]+$/u;
const HUMP_WORDS = /^(?:[a-z]+(?:[A-Z][a-z]+)+|[A-Z][a-z]+(?:[A-Z][a-z]+)+)$/u;

// Words of three letters or more with a short number between them (`Sha256Digest`): a word, no key. Words of one or two
// letters are not asked for, so a key of such chunks (`Hq8Nw4Yc6`) is never read as words.
const NUMBERED_WORDS = /^(?:[a-z]{3,}|[A-Z][a-z]{2,})(?:\d{1,4}[A-Z][a-z]{2,})+$/u;

/**
 * The NAME of a variable (capitals, digits, at least one underscore, and at least one part of three letters or more with no
 * digit): a pointer by name, no key (`DEEPSEEK_API_KEY_2`). A run of short mixed parts (`A9F3K2L8_Q7W2E4R6_Z1X8C5V3`) is a key.
 */
const VARIABLE_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;
const NAME_WORD = /(?:^|_)[A-Z]{3,}(?:_|$)/u;

/** A value that ends like a file, or starts like a key FILE's name (`id_ed25519`): a place a key is kept in, no key. */
const FILE_NAME = /(?:\.(?:pem|key|pub|json|crt|cer|p12|pfx|ppk|asc|gpg)$|^id_)/iu;

/**
 * Whether `value` (no quotes around it) is a key as {@link keyBesideWordRanges} judges it. `min` is the shortest length;
 * only the corpus counts pass anything but {@link KEY_MIN_LENGTH}.
 */
export function isKeyValue(value: string, min: number = KEY_MIN_LENGTH, strict = false): boolean {
  if (value.length < min || value.length > MAX_VALUE) return false;
  if (!KEY_LETTERS.test(value)) return false;
  if (value.startsWith('$') || PLACE.test(value)) return false;
  if (
    ONE_CHARACTER.test(value) ||
    DIGITS_ONLY.test(value) ||
    HUMP_WORDS.test(value) ||
    NUMBERED_WORDS.test(value) ||
    FILE_NAME.test(value) ||
    (VARIABLE_NAME.test(value) && NAME_WORD.test(value))
  )
    return false;
  if (PLACEHOLDER_START.test(value) && !/\d/u.test(value)) return false;
  if (PLACEHOLDER_END.test(value) && !/\d/u.test(value)) return false;
  const digit = /\d/u.test(value);
  const mixed = /[a-z]/u.test(value) && /[A-Z]/u.test(value);
  // Beside a name that is only weakly a credential's (`OPENAI_KEY`), the value must LOOK like a key: both cases AND a digit,
  // no dashed words (`v2-node-modules-20`).
  return strict ? digit && mixed && !value.includes('-') : digit || mixed;
}

/** The credential names that are not named by their tail: the header that carries the scheme and the key. */
const AUTHORIZATION = /^(?:proxy-)?authorization$/iu;

/** The words in front of `key` that make `…_key` a credential's name on its own (the glued, lower-case tail is read). */
const KEY_CREDENTIAL_WORDS = [
  'api',
  'secret',
  'private',
  'access',
  'auth',
  'signing',
  'client',
  'encryption',
  'service',
];

/** A name that says what the key is FOR and that it is no credential (`public_key`, `cache-key`, `hotkey`, `idempotency-key`). */
const HARMLESS_KEY = /public|cache|sort|partition|primary|foreign|hotkey|hostkey|i18n|idempotency|websocket/u;

/** How strongly a name says its value is a credential: `strong`, `weak` (ends in `key` alone) or none. */
export type NameStrength = 'strong' | 'weak';

/**
 * THIS rule's own name test. Narrower than {@link namesCredential} (which the flag rule and the mask keep, unchanged): a name
 * that ends in `key` is a credential's name only after a credential word (`api`, `secret`, `signing` …); alone or after any
 * other word it is `weak`: its value counts only when the value looks like a key, and not at all for a harmless word.
 * `token`, `secret`, `password` and `credentials` names are `strong`.
 */
export function nameStrength(name: string): NameStrength | undefined {
  if (AUTHORIZATION.test(name)) return 'strong';
  if (!namesCredential(name)) return undefined;
  const flat = name.replaceAll(/[-_. ]/gu, '').toLowerCase();
  if (!/keys?$/u.test(flat)) return 'strong';
  const stem = flat.replace(/s$/u, '');
  if (KEY_CREDENTIAL_WORDS.some(word => stem.endsWith(`${word}key`))) return 'strong';
  return HARMLESS_KEY.test(flat) ? undefined : 'weak';
}

/**
 * A name, its separator (`:` or `=`), an optional opening quote and an optional scheme word with its own optional quote.
 * The name starts after a character that cannot be part of one, so a long run is read from its start only.
 */
const PAIR =
  /(?<![A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_.-]{0,63})[ \t]*[:=][ \t]*["']?(?:(?:Bearer|Basic|Token)[ \t]+["']?)?/giu;

/** What ends a value inside an address query: `&` starts the next parameter, `#` the fragment. */
const QUERY_END = new Set(['&', '#']);

/** Whether a character ends a value outright: a blank, a quote or a comma. */
const isEnd = (character: string): boolean =>
  character === ' ' ||
  character === '\t' ||
  character === '\n' ||
  character === '\r' ||
  character === '"' ||
  character === "'" ||
  character === ',';

/** Where the value that starts at `from` ends: the first blank, quote or comma (and `&` or `#` in a query). */
function valueEnd(text: string, from: number, query: boolean): number {
  let at = from;
  const limit = Math.min(text.length, from + MAX_VALUE + 1);
  while (at < limit && !isEnd(text.charAt(at)) && !(query && QUERY_END.has(text.charAt(at)))) at += 1;
  return at;
}

/** Programs whose `-u` is `user:password`. */
const PASSWORD_PROGRAMS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'hurl', 'curlie', 'aria2c']);

/** Words in front of a program that are not the program (`sudo curl`, `env X=1 curl`). */
const WRAPPERS = new Set(['sudo', 'env', 'time', 'exec', 'nohup', 'command', 'nice', 'timeout']);

/** The program of the command that holds position `at`: the first word of its segment, past wrappers and `NAME=v`. */
function programAt(text: string, at: number): string {
  let from = at;
  const floor = Math.max(0, at - 1024);
  while (from > floor && !';|&\n(`'.includes(text.charAt(from - 1))) from -= 1;
  for (const word of text.slice(from, at).split(/[ \t]+/u)) {
    if (word === '' || WRAPPERS.has(word) || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(word) || word.startsWith('-')) continue;
    return (word.split('/').at(-1) ?? word).toLowerCase();
  }
  return '';
}

/** A `-u` flag in a text, with its value: the user name, `:` and the rest. */
const USER_FLAG = /(?<![A-Za-z0-9_.-])(?:-u|--user|--proxy-user)(?:[ \t]+|=)["']?([^\s:"'$`]{1,64}):/gu;

/** Programs that take `-u user:group` and are no password. */
export const USER_PROGRAMS_NOT_PASSWORD = new Set([
  'docker',
  'podman',
  'nerdctl',
  'kubectl',
  'su',
  'sudo',
  'chown',
  'useradd',
]);

/**
 * The ranges of every key beside its word in `text`, in order and without overlap. `before` is the word before `text`
 * when `text` is one word of a command line (`-u` then `name:pass`).
 */
export function keyBesideWordRanges(
  text: string,
  before?: string,
  min: number = KEY_MIN_LENGTH,
): readonly ValueRange[] {
  const ranges: ValueRange[] = [];
  const add = (from: number, to: number, strict = false): void => {
    if (to > from && isKeyValue(text.slice(from, to), min, strict)) ranges.push([from, to]);
  };
  PAIR.lastIndex = 0;
  for (let match = PAIR.exec(text); match !== null; match = PAIR.exec(text)) {
    const name = match[1] ?? '';
    const from = match.index + match[0].length;
    const strength = nameStrength(name);
    if (strength === undefined) continue;
    const query = ['?', '&'].includes(text.charAt(match.index - 1));
    const to = valueEnd(text, from, query);
    add(from, to, strength === 'weak');
    // The next name may start inside this value's run (`a=b=c`): continue after the pattern, never inside the value.
    PAIR.lastIndex = Math.max(PAIR.lastIndex, Math.min(to, text.length));
  }
  USER_FLAG.lastIndex = 0;
  for (let match = USER_FLAG.exec(text); match !== null; match = USER_FLAG.exec(text)) {
    if (!PASSWORD_PROGRAMS.has(programAt(text, match.index))) continue;
    const from = match.index + match[0].length;
    add(from, valueEnd(text, from, false));
  }
  // One word of a command line, after `-u`: `name:pass`.
  if (before !== undefined && /^(?:-u|--user|--proxy-user)$/u.test(before)) {
    const colon = text.indexOf(':');
    if (colon > 0 && !/[\s"'$`]/u.test(text.slice(0, colon))) add(colon + 1, valueEnd(text, colon + 1, false));
  }
  return ranges.toSorted((a, b) => a[0] - b[0]);
}

/**
 * The key in a value that is the VALUE of a map entry named `name` (`headers: {Authorization: "Bearer …"}`, `env: {OPENAI_KEY: …}`):
 * the same rule as a pair in a text, with the name given by the entry. A scheme word (`Bearer`, `Basic`, `Token`) in front stays
 * readable; the rest of the value must be the key whole.
 */
export function mapEntryRanges(name: string, value: string, min: number = KEY_MIN_LENGTH): readonly ValueRange[] {
  const strength = nameStrength(name);
  if (strength === undefined || value.length > MAX_VALUE + 16) return [];
  const from = /^(?:Bearer|Basic|Token)[ \t]+/iu.exec(value)?.[0].length ?? 0;
  return isKeyValue(value.slice(from), min, strength === 'weak') ? [[from, value.length]] : [];
}
