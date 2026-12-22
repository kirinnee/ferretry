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
import { isPemBegin } from './pem.ts';
import { unnamedSecretRanges } from './unnamed.ts';
import { looksSecret, looksSecretShown } from './words.ts';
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

/** The same, with the name test widened to {@link looksSecretShown}: what a display may not show. */
const shownNamedSecret = (name: string, value: string): boolean => looksSecretShown(name, value) || sealed(name, value);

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
 * - `hide` (the default, and the Files page): nothing. A 40/64-hex run, a UUID and a kebab word are all hidden.
 * - `show` (component text): a bare 40/64-hex run (a Git object id, a content hash).
 * - `settings` (settings entries, environment rows, conflict sentences, the Resolved view, held sentences, copy review
 *   rows, the login view): a kebab word (`--dangerously-skip-permissions`, `allow-dangerously-skip-permissions`).
 * - `config` (the configuration file read, `GET /v1/config/file` and `config_read`): what `words` leaves readable, EXCEPT a
 *   UUID, which stays hidden (a configuration file shows a bare hash, a kebab word and a store path, as it always did).
 * - `words` (a command's arguments, flags, command and url): a kebab word, a bare 40/64-hex run, a UUID, and a
 *   `/nix/store` path whose hash is followed by words; a path or url is read piece by piece (between `/`), so one made of
 *   such pieces is readable too.
 */
export type PublicIds = 'hide' | 'show' | 'settings' | 'words' | 'config';

const HEX_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const STORE_HASH = /(^|\/)nix\/store\/[0-9a-z]{32}-/u;

/** One piece of a kebab word: lowercase letters that read as a word (a vowel, no run of 6 consonants), a short stub, or a short number. */
const wordPiece = (piece: string): boolean =>
  (/^[a-z]{1,15}[0-9]{0,2}$/u.test(piece) &&
    (piece.length <= 3 || /[aeiouy]/u.test(piece)) &&
    !/[^aeiouy]{6}/u.test(piece)) ||
  /^[0-9]{1,4}$/u.test(piece);

/** Whether a run is words joined by `-`, `_` or `/` (a flag, a package, a path of words): every piece reads as a word. */
const wordsRun = (run: string): boolean => {
  const pieces = run.split(/[-_/]/u).filter(piece => piece !== '');
  return pieces.length >= 1 && pieces.every(wordPiece);
};

/** Whether `run` is one the surface's reading leaves readable ({@link PublicIds}). */
const readable = (run: string, publicIds: PublicIds): boolean => {
  if (publicIds === 'hide') return false;
  if (publicIds === 'show') return HEX_ID.test(run);
  if (publicIds === 'settings') return wordsRun(run);
  if (publicIds === 'config') return readable(run, 'words') && !run.split('/').some(piece => UUID.test(piece));
  // Piece by piece, so a path or a url of readable pieces stays readable; a store path's hash is not a piece.
  return run
    .replace(STORE_HASH, '$1nix/store/')
    .split('/')
    .filter(piece => piece !== '')
    .every(piece => HEX_ID.test(piece) || UUID.test(piece) || wordsRun(piece));
};

/**
 * The key-like runs of `text` ({@link unnamedSecretRanges}) that the surface's reading ({@link PublicIds}) does not leave
 * readable. THE ONE place that difference is decided.
 */
export const unnamedRanges = (
  text: string,
  publicIds: PublicIds,
): readonly { readonly start: number; readonly end: number }[] =>
  unnamedSecretRanges(text).filter(({ start, end }) => !readable(text.slice(start, end), publicIds));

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
    refusedByWriteRule(name, value) ||
    holdsNamedSecret(value) ||
    unnamedRanges(text, publicIds).length > 0
  );
}
