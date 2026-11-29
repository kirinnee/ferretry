import { shannonEntropy } from './write-rule.ts';

/**
 * Outbound file-body heuristic, independent of known vault values and credential names. Copies have new identities:
 * mask base64/hex (including URL-safe base64) runs of at least 32 characters with at least 3.5 bits per character.
 * 40/64-character hexadecimal object ids are left to the named/known-value masks: the unnamed heuristic cannot
 * distinguish them from Git SHA-1/SHA-256 ids. Other long identifiers or paths can also match. It is not
 * a write rule or a guarantee against encodings, split strings, compressed content or shorter unknown credentials.
 */
export function unnamedSecretRanges(text: string): readonly { readonly start: number; readonly end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{32,}={0,2}/gu))
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(match[0]) && shannonEntropy(match[0]) >= 3.5)
      ranges.push({ start: match.index, end: match.index + match[0].length });
  return ranges;
}
