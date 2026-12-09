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
    if (shannonEntropy(match[0]) >= 3.5) ranges.push({ start: match.index, end: match.index + match[0].length });
  // A match leaves its whole input in `RegExp.input` (and `leftContext`) until another regex replaces it, and this text is
  // not masked yet (a file body next to the value it holds): a match of nothing against nothing resets those.
  /(?:)/u.exec('');
  return ranges;
}
