import { shannonEntropy } from './write-rule.ts';

/**
 * Outbound file-body heuristic, independent of known vault values and credential names. Copies have new identities:
 * mask base64/hex (including URL-safe base64) runs of at least 32 characters with at least 3.5 bits per character.
 * Hexadecimal credentials of 40/64 characters are included. Long identifiers or paths can also match. It is not
 * a write rule or a guarantee against encodings, split strings, compressed content or shorter unknown credentials.
 */
export function unnamedSecretRanges(text: string): readonly { readonly start: number; readonly end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{32,}={0,2}/gu))
    if (!isPathLike(match[0]) && shannonEntropy(match[0]) >= 3.5)
      ranges.push({ start: match.index, end: match.index + match[0].length });
  // A match leaves its whole input in `RegExp.input` (and `leftContext`) until another regex replaces it, and this text is
  // not masked yet (a file body next to the value it holds): a match of nothing against nothing resets those.
  /(?:)/u.exec('');
  return ranges;
}

/** One path segment written as words: lowercase (or Capitalised, or ALLCAPS) letters, digits, `-` and `_`. */
const WORDLIKE_SEGMENT = /^(?:[A-Z]?[a-z0-9_-]+|[A-Z0-9_-]+)$/u;

/** One camel/Pascal hump: a word of 2+ lowercase letters (or an ALLCAPS acronym of 2+), optional digits after it (`Atomi`, `Cloud`, `AI`, `V2`). */
const CAMEL_HUMP = /^(?:[A-Z]?[a-z]{2,}|[A-Z]{2,})\d*$/u;

/**
 * A mixed-case segment written as words (`AtomiCloud`, `OpenTelemetry`, `GoogleCloudPlatform`): split where a lowercase letter or digit is
 * followed by a capital, and every hump must be a real word. Random mixed-case noise (`aB3dE5gH`) breaks into one- and two-letter humps.
 */
function isCamelWords(segment: string): boolean {
  return segment.split(/(?<=[a-z0-9])(?=[A-Z])/u).every(hump => CAMEL_HUMP.test(hump));
}

const isWordLike = (segment: string): boolean => WORDLIKE_SEGMENT.test(segment) || isCamelWords(segment);

/** A piece that is a key, not a word: hex of 8+ mixing digits and letters, or 17+ letters with digits (base32/36 ids, AKIA…). */
const NOISY_PIECE = /^(?=\D*\d)(?=.*[a-f])[0-9a-f]{8,}$|^(?=\D*\d)(?=.*[a-z])[a-z0-9]{17,}$/iu;

/**
 * A run that is a `/`-separated path of word-like segments (`com/aws/aws-sdk-go-v2/service/s3`, `@scope/pkg/sub` after its
 * `@`): the `/` is in the run's alphabet because base64 uses it, but a key's segments are random mixed-case noise and a path's
 * are words (including camelCase words, like an organisation named `AtomiCloud`). A run with one noisy segment, a `+` or `=` padding is not a path and is still masked, so a token glued to a path is.
 */
function isPathLike(run: string): boolean {
  if (!run.includes('/')) return false;
  const segments = run.split('/').filter(segment => segment !== '');
  return (
    segments.length >= 2 &&
    segments.every(segment => isWordLike(segment) && !segment.split(/[-_]/u).some(piece => NOISY_PIECE.test(piece)))
  );
}
