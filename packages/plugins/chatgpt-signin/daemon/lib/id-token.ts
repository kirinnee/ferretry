import { ISSUER } from '../../contract/index.ts';
import { base64UrlDecode } from './pkce.ts';

interface IdClaims {
  readonly sub: string;
  readonly email?: string;
  readonly iss: string;
  readonly exp: number;
}

export type IdTokenOutcome =
  | { readonly ok: true; readonly claims: IdClaims }
  | { readonly ok: false; readonly sentence: string };

const bad = (sentence: string): IdTokenOutcome => ({ ok: false, sentence });
const decoder = new TextDecoder();

const json = (part: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(decoder.decode(base64UrlDecode(part)));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

/** A key of the issuer's published JWKS (RFC 7517), as far as RS256 verification needs. */
export interface Jwk {
  readonly kty?: string;
  readonly kid?: string;
  readonly n?: string;
  readonly e?: string;
  readonly alg?: string;
  readonly use?: string;
}

export interface IdTokenCheck {
  /** The issuer's keys. Fetched only from the fixed JWKS address, never a URL a token names (`jku`, `x5u` are ignored). */
  readonly keys: readonly Jwk[];
  /** The ISSUED client id: the audience must contain it. */
  readonly clientId: string;
  /** The nonce saved for THIS attempt. */
  readonly nonce: string;
  readonly nowMs: number;
}

const SKEW_SECONDS = 60;

/**
 * Validates an ID token the way OpenAI's docs require (Registration and sign-in §4): the RS256 signature against the
 * issuer's published keys, the issuer, the audience against the issued client id, expiry and the nonce; the validated
 * `sub` is the account identity. Sentences never carry a claim or the token.
 */
export async function verifyIdToken(idToken: string, check: IdTokenCheck): Promise<IdTokenOutcome> {
  const parts = idToken.split('.');
  if (parts.length !== 3) return bad('OpenAI’s sign-in answer was not in the expected form, so nothing was saved.');
  const [head, body, signature] = parts as [string, string, string];
  const header = json(head);
  const claims = json(body);
  if (header === undefined || claims === undefined)
    return bad('OpenAI’s sign-in answer could not be read, so nothing was saved.');
  if (header.alg !== 'RS256') return bad('OpenAI’s sign-in answer used a signing method Ferretry does not accept.');
  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const candidates = check.keys.filter(
    key => key.kty === 'RSA' && (kid === undefined || key.kid === kid) && key.use !== 'enc',
  );
  let verified = false;
  for (const key of candidates) {
    if (key.n === undefined || key.e === undefined) continue;
    try {
      const imported = await crypto.subtle.importKey(
        'jwk',
        { kty: 'RSA', n: key.n, e: key.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      const data = new TextEncoder().encode(`${head}.${body}`);
      if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', imported, base64UrlDecode(signature), data)) {
        verified = true;
        break;
      }
    } catch {
      // A key that cannot be imported is not the signer.
    }
  }
  if (!verified) return bad('OpenAI’s sign-in answer was not signed by OpenAI’s published keys, so nothing was saved.');
  if (claims.iss !== ISSUER) return bad('OpenAI’s sign-in answer came from a different issuer, so nothing was saved.');
  const audience = claims.aud;
  const audiences = Array.isArray(audience) ? audience : [audience];
  if (!audiences.includes(check.clientId))
    return bad('OpenAI’s sign-in answer was issued for a different client, so nothing was saved.');
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;
  if (exp * 1000 < check.nowMs - SKEW_SECONDS * 1000) return bad('OpenAI’s sign-in answer had already expired.');
  if (claims.nonce !== check.nonce)
    return bad('OpenAI’s sign-in answer did not match this sign-in attempt, so nothing was saved.');
  const sub = claims.sub;
  if (typeof sub !== 'string' || sub === '')
    return bad('OpenAI’s sign-in answer named no account, so nothing was saved.');
  const email = typeof claims.email === 'string' ? claims.email : undefined;
  return { ok: true, claims: { sub, ...(email === undefined ? {} : { email }), iss: ISSUER, exp } };
}
