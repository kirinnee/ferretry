import { namesCredential } from './words.ts';
import { versionWordRanges } from './version-word.ts';
import { shannonEntropy } from './write-rule.ts';

/**
 * Outbound file-body heuristic, independent of known vault values and credential names. Copies have new identities:
 * mask base64/hex (including URL-safe base64) runs of at least 32 characters with at least 3.5 bits per character.
 * Hexadecimal credentials of 40/64 characters are included. Long identifiers or paths can also match. It is not
 * a write rule or a guarantee against encodings, split strings, compressed content or shorter unknown credentials.
 */
export function unnamedSecretRanges(text: string): readonly { readonly start: number; readonly end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const versions = versionWordRanges(text);
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{32,}={0,2}/gu))
    if (
      !isVersionRun(text, match.index, match[0], versions) &&
      !isPathLike(match[0]) &&
      !(isCodeIdentifier(match[0]) && !assignedToCredential(text, match.index)) &&
      shannonEntropy(match[0]) >= 3.5
    )
      ranges.push({ start: match.index, end: match.index + match[0].length });
  // A match leaves its whole input in `RegExp.input` (and `leftContext`) until another regex replaces it, and this text is
  // not masked yet (a file body next to the value it holds): a match of nothing against nothing resets those.
  /(?:)/u.exec('');
  return ranges;
}

/** The key a run is the value of (`DB_PASSWORD=`, `password = "`, `apiKey: '`, `cfg.secret := `), read from at most 64 characters before it. */
const ASSIGNED_KEY = /([A-Za-z0-9_.-]+)["'`]?\s*(?::=|=>|[=:])\s*["'`]?$/u;

/** A value assigned to a credential-named key is judged as a secret even when it reads as words: a passphrase is words. */
export function assignedToCredential(text: string, at: number): boolean {
  const key = ASSIGNED_KEY.exec(text.slice(Math.max(0, at - 64), at))?.[1];
  return key !== undefined && namesCredential(key.split('.').at(-1) ?? key);
}

/**
 * Whether a run is a VERSION WORD (`version-word.ts`) and nothing more: the run IS the hex, or ends in it with only a path
 * of words (`NixOS/nixpkgs/`) in front. A place assigned to a credential name (`TOKEN=github:…`) is no version.
 */
function isVersionRun(
  text: string,
  start: number,
  run: string,
  versions: readonly { readonly start: number; readonly end: number; readonly placeStart: number }[],
): boolean {
  const end = start + run.length;
  const version = versions.find(word => word.end === end && word.start >= start);
  if (version === undefined || assignedToCredential(text, version.placeStart)) return false;
  const lead = text.slice(start, version.start);
  return lead === '' || isPathLike(lead);
}

/** Spelled-out acronyms that carry no vowel; any other all-caps token must look like a word. */
const ACRONYMS = new Set([
  'API',
  'HTTP',
  'HTTPS',
  'URL',
  'URI',
  'XML',
  'SQL',
  'CSS',
  'GRPC',
  'RPC',
  'JWT',
  'TLS',
  'SSL',
  'TCP',
  'UDP',
  'DNS',
  'SDK',
  'CLI',
  'CPU',
  'GPU',
  'JSON',
  'HTML',
  'NS',
]);

/** A letter token that reads as a word: a vowel, no run of 6+ consonants, and short (random letters have neither). */
const readsAsWord = (token: string, max: number): boolean =>
  ACRONYMS.has(token.toUpperCase()) ||
  (token.length <= max && /[aeiouy]/iu.test(token) && !/[^aeiouy]{6}/iu.test(token));

/**
 * An identifier written as words (`PostApiVVersionBookingCompleteIdWithBody`, `HTTPServerResponseWriter`, `MAX_CONCURRENT_STREAMS`,
 * `Oauth2TokenExchangeV1Beta2Request`): only `[A-Za-z0-9_]`, and split at `_`, digit runs and case boundaries into tokens that each read
 * as a word, a known acronym or a short digit run. Random mixed-case or base64 noise breaks into one- and two-letter vowel-less
 * pieces and fails, and a token prefix (`ghp_`, `sk_live_`, `github_pat_`) is itself no word, so a real key never takes this route.
 * A lone capital (the `V` of `/v{version}`) and a digit run are allowed a few times, not throughout.
 */
function isCodeIdentifier(run: string): boolean {
  if (!/^[A-Za-z0-9_]+$/u.test(run)) return false;
  let loose = 0;
  let letters = 0;
  let words = 0;
  let capital = false;
  for (const [token] of run.matchAll(/[A-Z][a-z]+|[a-z]+|[A-Z]+(?![a-z])|\d+|_/gu)) {
    const lone = token.length === 1 && /[A-Z]/u.test(token);
    // `V1` and `S3` are one unit: the capital counts, the digits right after it do not.
    if (/^\d+$/u.test(token) ? token.length > 2 || (!capital && ++loose > 3) : lone && ++loose > 3) return false;
    if (/^[A-Za-z]{2,}$/u.test(token)) {
      if (!readsAsWord(token, /^[A-Z]+$/u.test(token) ? 12 : 15)) return false;
      letters += token.length;
      words++;
    } else if (/^[a-z]$/u.test(token)) return false;
    capital = lone;
  }
  // Random pieces that happen to read as words are short; real identifiers average four letters or more per word.
  return words >= 3 && letters / words >= 4;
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
