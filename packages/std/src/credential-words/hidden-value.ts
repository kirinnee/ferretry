/**
 * THE ONE PREDICATE for "is this value hidden": a value shown beside its name (a settings entry, an environment row, a
 * conflict sentence, a flag, a copy review row) is hidden when {@link hiddenValue} says so, and no place keeps a rule of
 * its own. Composed only of the rules that already exist: the name rule and the known shapes ({@link looksSecret}), the
 * `iv` / `ciphertext` name rule, the write rule's own reading of the PARSED value ({@link findRawSecrets},
 * {@link findFlagSecrets}), list nesting, and the key-like unnamed run ({@link unnamedSecretRanges}).
 *
 * Pure: no IO.
 */
import { unnamedSecretRanges } from './unnamed.ts';
import { looksSecret } from './words.ts';
import { findFlagSecrets, findRawSecrets } from './write-rule.ts';

/** A sealed vault field's `iv` or `ciphertext` key: the whole name, or its last dotted, dashed or underscored word. */
const SEALED_NAME = /(?:^|[._-])(?:iv|ciphertext)$/iu;

/** Base64 of 16 or more characters: a sealed field's 96-bit AES-GCM IV is 16, shorter than the 32-character unnamed rule. */
const BASE64_VALUE = /^[A-Za-z0-9+/]{16,}={0,2}$/u;

/** Whether a key is a sealed field's `iv` or `ciphertext` (the text rules of a file body read the key before the value). */
export const namesSealedField = (name: string): boolean => SEALED_NAME.test(name);

/** Whether `value` is the base64 value of a sealed field's `iv` / `ciphertext` held under `name`. */
export const sealedFieldSecret = (name: string, value: string): boolean =>
  SEALED_NAME.test(name) && BASE64_VALUE.test(value);

/**
 * Whether a string value is a secret by the NAME it is held under: the fleet's {@link looksSecret} (a credential word,
 * a known shape), or the base64 value of a sealed field's `iv` / `ciphertext`, which no credential word names and no
 * unnamed-run rule reaches.
 */
export const namedSecret = (name: string, value: string): boolean =>
  looksSecret(name, value) || sealedFieldSecret(name, value);

/** Whether the write rule refuses `value` as the value of a field called `name`; the PARSED value is judged, never its JSON text. */
const refusedUnder = (name: string, value: unknown): boolean =>
  findRawSecrets({ [name]: value }).length > 0 || findFlagSecrets({ [name]: value }).length > 0;

/** Whether the write rule refuses `value` under `key` as written, or under its last dotted part, the name the document holds it by. */
const refusedByWriteRule = (key: string, value: unknown): boolean => {
  const name = key.slice(key.lastIndexOf('.') + 1);
  return refusedUnder(key, value) || (name !== key && refusedUnder(name, value));
};

/** Whether a list or object holds, at any depth, a named string that {@link namedSecret} refuses: `{"vault":[{"iv":"…"}]}`. */
const holdsNamedSecret = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(holdsNamedSecret);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, child]) =>
    typeof child === 'string' ? namedSecret(key, child) : holdsNamedSecret(child),
  );
};

/**
 * What a surface does with a bare 40- or 64-hex run (a Git object id, a content hash). File bodies and settings HIDE it
 * on purpose, since it may be a credential (`hide`, the default); component text SHOWS it (`show`). The option reaches
 * NOTHING else: a UUID (36 characters, dashes inside the run alphabet) and any other key-like run are hidden under BOTH.
 */
export type PublicIds = 'show' | 'hide';

const PUBLIC_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;

/**
 * What a surface does with a long run that only READS AS WORDS: a dashed name of three or more words
 * (`review-loop-manager-for-large-pull-requests`, an npm or profile name) or a `/nix/store/<hash>-name` path. The
 * configuration read SHOWS them (`show`: they were always readable there and are no credential); every other surface
 * keeps its own reading (`hide`, the default). A UUID, a hash or any run with a noisy piece is judged the same under both.
 */
export type ReadableNames = 'show' | 'hide';

/** A word of a dashed name: lowercase letters with a vowel. */
const NAME_WORD = /^(?=[a-z]*[aeiouy])[a-z]{2,15}$/u;

/** A short number or version piece of a dashed name: `5`, `2024`, `v2`, `4o`. */
const NAME_NUMBER = /^(?:\d{1,4}|[a-z]\d{1,2}|\d{1,2}[a-z])$/u;

/** A store path's own hash (32 characters) and, after it, the name: pieces of lowercase letters and digits. */
const STORE_PATH = /^\/nix\/store\/[0-9a-z]{32}-([^]*)$/u;

/** A piece of a store path's name: short lowercase letters and digits (`claude`, `python3`, `2`), or none. */
const STORE_PIECE = /^[a-z0-9_]{0,15}$/u;

/** Whether a run is a dashed name of words, or a store path. */
function readsAsName(run: string): boolean {
  const store = STORE_PATH.exec(run);
  if (store !== null) return (store[1] ?? '').split(/[-/]/u).every(piece => STORE_PIECE.test(piece));
  if (run.includes('/')) return false;
  const pieces = run.split('-');
  return (
    pieces.every(piece => NAME_WORD.test(piece) || NAME_NUMBER.test(piece)) &&
    pieces.filter(piece => NAME_WORD.test(piece)).length >= 3
  );
}

/**
 * The key-like runs of `text` ({@link unnamedSecretRanges}); with `publicIds: 'show'` a run that is exactly a Git object
 * id or a content hash is left out, and with `names: 'show'` a run that reads as a name ({@link ReadableNames}) is left
 * out. THE ONE place those differences are decided, so no surface keeps a copy of them.
 */
export const unnamedRanges = (
  text: string,
  publicIds: PublicIds,
  names: ReadableNames = 'hide',
): readonly { readonly start: number; readonly end: number }[] =>
  publicIds === 'hide' && names === 'hide'
    ? unnamedSecretRanges(text)
    : unnamedSecretRanges(text).filter(({ start, end }) => {
        const run = text.slice(start, end);
        return !(publicIds === 'show' && PUBLIC_ID.test(run)) && !(names === 'show' && readsAsName(run));
      });

/** A value in words: a string as it is, anything else as its JSON text. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));

/**
 * Whether a value shown under `name` is hidden. `name` is the key the document holds it by (a dotted settings key such
 * as `permissions.defaultMode` is judged as written and by its last part); `value` is the PARSED value, a string or
 * anything a settings document holds. `publicIds` is {@link PublicIds} and `names` is {@link ReadableNames}; the configuration
 * read passes `show` for both, every other surface keeps the default, `hide`.
 * A hidden value is never shown, in whole or in part.
 */
export function hiddenValue(
  name: string,
  value: unknown,
  publicIds: PublicIds = 'hide',
  names: ReadableNames = 'hide',
): boolean {
  const text = textOf(value);
  return (
    namedSecret(name, text) ||
    refusedByWriteRule(name, value) ||
    holdsNamedSecret(value) ||
    unnamedRanges(text, publicIds, names).length > 0
  );
}
