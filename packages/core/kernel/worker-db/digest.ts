import { createHash } from 'node:crypto';
import { canonicalJson } from '@ferretry/std';

/**
 * The digest of a request payload: sha256 (hex) of its RFC 8785 canonical JSON, so key order and number spelling never
 * make one request look like two. Every caller of `mutate` uses this one function. A payload that is not I-JSON
 * (`NaN`, a function, a lone surrogate) is a bug in the caller and throws a `RangeError`.
 */
export function requestDigest(payload: unknown): string {
  const canonical = canonicalJson(payload);
  if (!canonical.ok) throw new RangeError(`the request payload has no canonical form: ${canonical.reason}`);
  return createHash('sha256').update(canonical.text, 'utf8').digest('hex');
}
