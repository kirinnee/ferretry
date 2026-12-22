/**
 * THE ONE PREDICATE for "is this value hidden": a value shown beside its name (a settings entry, an environment row, a
 * conflict sentence, a flag, a copy review row) is hidden when {@link hiddenValue} says so, and no place keeps a rule of
 * its own. Composed only of the rules that already exist: the name rule and the known shapes ({@link looksSecretShown}),
 * the `iv` / `ciphertext` name rule, a PEM private key header, the write rule's own reading of the PARSED value
 * ({@link findRawSecrets}, {@link findFlagSecrets}), list nesting, and the key-like unnamed run
 * ({@link unnamedSecretRanges}).
 *
 * Pure: no IO.
 */
import { MIN_SECRET_VALUE_LENGTH } from '../secret-reference.ts';
import { isPemBegin } from './pem.ts';
import { assignedToCredential, unnamedSecretRanges } from './unnamed.ts';
import { looksSecret, looksSecretShown, pointsElsewhere, startsLikeToken } from './words.ts';
import { findFlagSecrets, findRawSecrets } from './write-rule.ts';

/** A sealed vault field's `iv` or `ciphertext` key: the whole name, or its last dotted, dashed or underscored word. */
const SEALED_NAME = /(?:^|[._-])(?:iv|ciphertext)$/iu;

/** Base64 of 16 or more characters: a sealed field's 96-bit AES-GCM IV is 16, shorter than the 32-character unnamed rule. */
const BASE64_VALUE = /^[A-Za-z0-9+/]{16,}={0,2}$/u;

const sealed = (name: string, value: string): boolean => SEALED_NAME.test(name) && BASE64_VALUE.test(value);

/** Whether a key is a sealed field's `iv` or `ciphertext` (the text rules of a file body read the key before the value). */
export const namesSealedField = (name: string): boolean => SEALED_NAME.test(name);

/** Whether `value` is the base64 value of a sealed field's `iv` / `ciphertext` held under `name`. */
export const sealedFieldSecret = sealed;

/**
 * Whether a string value is a secret by the NARROW name rule: the fleet's {@link looksSecret} (a credential word, a
 * known shape), or the base64 value of a sealed field's `iv` / `ciphertext`. It is the rule that CUTS credential-named
 * lines out of instruction and hook text; what a value may SHOW is asked of {@link hiddenValue}, which reads the wider name
 * test (a name that merely ENDS in a credential word: `DBPASSWORD`, `SIGNING_KEY`).
 */
export const namedSecret = (name: string, value: string): boolean => looksSecret(name, value) || sealed(name, value);

/** One glued word that ends in a credential word (`GATEWAYTOKEN`, `MYAPIKEY`, `DBPASSWORD`); a plain `…KEY` ending (`PORTKEY`) is not enough here. */
const GLUED_CREDENTIAL_WORD = /(?:APIKEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)S?$/u;

/** Whether ANY part of a name (split at anything that is not a letter or a digit) is a glued word that ends in a credential word: `DBPASSWORD_OLD`, `MYTOKEN_2`. */
const gluedCredentialName = (name: string): boolean =>
  name
    .toUpperCase()
    .split(/[^A-Z0-9]+/u)
    .some(word => GLUED_CREDENTIAL_WORD.test(word));

/**
 * The same, with the name test widened to {@link looksSecretShown} and to a credential word glued in ANY part of the
 * name: what a display may not show. A value shorter than the store accepts, or one that only points at a secret, is
 * no credential.
 */
const shownNamedSecret = (name: string, value: string): boolean =>
  looksSecretShown(name, value) ||
  // A name that ends in a separator (`OPENAI_KEY_`) is read by its last non-empty part.
  looksSecretShown(name.replace(/(?<![^A-Za-z0-9])[^A-Za-z0-9]+$/u, ''), value) ||
  sealed(name, value) ||
  (value.length >= MIN_SECRET_VALUE_LENGTH && !pointsElsewhere(value) && gluedCredentialName(name));

/**
 * A reference named like a token (`$sk_live_ab`, `$Bearerghp_…`): a token pasted behind a dollar sign, with letters or
 * not between them, is a credential, not a pointer.
 */
const namesAToken = (text: string): boolean => {
  const named = /^\$\{?([^}\s]*)\}?$/u.exec(text)?.[1];
  if (named === undefined) return false;
  // A token form may start behind a few characters of the name (`$abc_ghp_…`, `$a1ghp_…`): the first 24 offsets are tried.
  for (let at = 0; at <= Math.min(named.length, 24); at += 1) if (startsLikeToken(named.slice(at))) return true;
  return false;
};

/** Whether the write rule refuses `value` as the value of a field called `name`; the PARSED value is judged, never its JSON text. */
export const refusedUnder = (name: string, value: unknown): boolean =>
  findRawSecrets({ [name]: value }).length > 0 || findFlagSecrets({ [name]: value }).length > 0;

/** Whether the write rule refuses `value` under `key` as written, or under its last dotted part, the name the document holds it by. */
const refusedByWriteRule = (key: string, value: unknown): boolean => {
  const name = key.slice(key.lastIndexOf('.') + 1);
  return refusedUnder(key, value) || (name !== key && refusedUnder(name, value));
};

/** Whether a list or object holds, at any depth, a named string that {@link shownNamedSecret} refuses: `{"vault":[{"iv":"…"}]}`. */
const holdsNamedSecret = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(holdsNamedSecret);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, child]) =>
    typeof child === 'string' ? shownNamedSecret(key, child) : holdsNamedSecret(child),
  );
};

/**
 * What a surface leaves readable among the key-like runs of its text. Each surface names ITS reading; nothing is decided
 * anywhere else, so no surface keeps a copy of the difference:
 *
 * - `hide` (the default, the Files page, settings entries and the Resolved view): nothing. A 40/64-hex run, a UUID and a
 *   kebab word are all hidden.
 * - `show` (component text): a bare 40/64-hex run (a Git object id, a content hash).
 * - `settings` (environment rows, conflict sentences, the overridden row, copy review rows, the login view): a launch flag
 *   made of words (`--dangerously-skip-permissions`).
 * - `config` (the configuration file read, `GET /v1/config/file` and `config_read`): what `words` leaves readable, EXCEPT a
 *   UUID, which stays hidden (a configuration file shows a bare hash, a kebab word and a store path, as it always did).
 * - `words` (a command's arguments, flags, command and url, and a held sentence): a kebab word, a bare 40/64-hex run, a
 *   UUID, and a `/nix/store` path whose hash is followed by words; a path or url is read piece by piece (between `/`), so
 *   one made of such pieces is readable too.
 *
 * Under every reading, a run the text right before it assigns to a credential name (`password: <words>`) is hidden.
 */
export type PublicIds = 'hide' | 'show' | 'settings' | 'words' | 'config';

const HEX_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const STORE_HASH = /(^|\/)nix\/store\/[0-9a-z]{32}-/u;

/** Short words a kebab run may hold between longer ones (`allow-dangerously-skip-permissions`, `read-and-write`). */
const SHORT_WORDS: ReadonlySet<string> = new Set([
  ...['a', 'ai', 'an', 'and', 'any', 'all', 'api', 'app', 'as', 'at', 'bun', 'by', 'cli', 'css', 'db', 'dev', 'docs'],
  ...[
    'fs',
    'for',
    'get',
    'git',
    'html',
    'http',
    'https',
    'id',
    'in',
    'io',
    'is',
    'it',
    'js',
    'json',
    'key',
    'llm',
    'mcp',
  ],
  ...['no', 'not', 'npm', 'of', 'on', 'or', 'os', 'pnpm', 'run', 'sdk', 'set', 'sql', 'ssh', 'the', 'tls', 'to', 'ts'],
  ...['ui', 'uri', 'url', 'use', 'v', 'with', 'x', 'yaml', 'com', 'org', 'net', 'www', 'co'],
]);

/** A word of four or more letters that reads as one: lowercase or Capitalised, a vowel in a fifth of it, no run of five consonants. */
const longWord = (piece: string): boolean =>
  /^[A-Z]?[a-z]{4,15}$/u.test(piece) &&
  (piece.match(/[aeiouy]/giu)?.length ?? 0) * 5 >= piece.length &&
  !/[^aeiouy]{5}/iu.test(piece);

/** The pieces of a run between `-` and `_`. */
const piecesOf = (run: string): readonly string[] => run.split(/[-_]/u).filter(piece => piece !== '');

/**
 * Whether one piece reads as a word: four or more letters that read as one, a number of up to four digits, a known short
 * word, or a short piece with a vowel when the text around it holds a long word too (`anyLong`). Random groups
 * (`igm-gof-trv`, `qz7-xk4-bv9`) have no long word and no known short word.
 */
const wordPiece = (piece: string, anyLong: boolean): boolean =>
  longWord(piece) ||
  /^[0-9]{1,4}$/u.test(piece) ||
  SHORT_WORDS.has(piece.toLowerCase()) ||
  (anyLong && /^[A-Za-z]{1,3}[0-9]?$/u.test(piece) && /[aeiouy]/iu.test(piece));

/** Whether a run is words joined by `-` or `_` (a flag, a package name): every piece reads as a word. */
const wordsRun = (run: string): boolean => {
  const pieces = piecesOf(run);
  const anyLong = pieces.some(longWord);
  return pieces.length >= 1 && pieces.every(piece => wordPiece(piece, anyLong));
};

/** Whether `run` is one the surface's reading leaves readable ({@link PublicIds}). */
const readable = (run: string, publicIds: PublicIds): boolean => {
  if (publicIds === 'hide') return false;
  if (publicIds === 'show') return HEX_ID.test(run);
  if (publicIds === 'settings') return /^--?[a-z]/u.test(run) && wordsRun(run);
  if (publicIds === 'config') return !run.split('/').some(piece => UUID.test(piece)) && readable(run, 'words');
  // Piece by piece between `/`, so a path or a url of readable pieces stays readable; a store path's hash is not a piece.
  const segments = run
    .replace(STORE_HASH, '$1nix/store/')
    .split('/')
    .filter(segment => segment !== '')
    .filter(segment => !HEX_ID.test(segment) && !UUID.test(segment));
  const pieces = segments.flatMap(segment => piecesOf(segment));
  const anyLong = pieces.some(longWord);
  return pieces.every(piece => wordPiece(piece, anyLong));
};

/**
 * The key-like runs of `text` ({@link unnamedSecretRanges}) that the surface's reading ({@link PublicIds}) does not leave
 * readable. THE ONE place that difference is decided.
 */
export const unnamedRanges = (
  text: string,
  publicIds: PublicIds,
): readonly { readonly start: number; readonly end: number }[] =>
  // A run the text right before it assigns to a credential name (`password: <words>`) is never left readable.
  unnamedSecretRanges(text).filter(
    ({ start, end }) => !readable(text.slice(start, end), publicIds) || assignedToCredential(text, start),
  );

/** Whether any string inside a list or an object has a run the reading does not leave readable: each string is read on its own, as written. */
const holdsHiddenRun = (value: unknown, publicIds: PublicIds): boolean => {
  if (typeof value === 'string') return unnamedRanges(value, publicIds).length > 0;
  if (Array.isArray(value)) return value.some(item => holdsHiddenRun(item, publicIds));
  if (typeof value !== 'object' || value === null) return false;
  return Object.values(value).some(child => holdsHiddenRun(child, publicIds));
};

/** A value in words: a string as it is, anything else as its JSON text. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));

/**
 * Whether a value shown under `name` is hidden. `name` is the key the document holds it by (a dotted settings key such
 * as `permissions.defaultMode` is judged as written and by its last part); `value` is the PARSED value, a string or
 * anything a settings document holds. `publicIds` is the surface's reading ({@link PublicIds}); the default hides the
 * most. A hidden value is never shown, in whole or in part.
 */
export function hiddenValue(name: string, value: unknown, publicIds: PublicIds = 'hide'): boolean {
  const text = textOf(value);
  return (
    shownNamedSecret(name, text) ||
    isPemBegin(text) ||
    namesAToken(text) ||
    refusedByWriteRule(name, value) ||
    holdsNamedSecret(value) ||
    unnamedRanges(text, publicIds).length > 0 ||
    (typeof value !== 'string' && holdsHiddenRun(value, publicIds))
  );
}
