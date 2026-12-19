import type { Crypto } from './ports.ts';

/** base64url without padding (RFC 7636 §4.2). */
export function base64Url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

export function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> {
  const padded = text
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(text.length / 4) * 4, '=');
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

export interface Pkce {
  readonly verifier: string;
  readonly challenge: string;
}

/** A fresh verifier (43 characters from 32 random bytes) and its S256 challenge. */
export async function makePkce(crypto: Crypto): Promise<Pkce> {
  const verifier = base64Url(crypto.randomBytes(32));
  return { verifier, challenge: base64Url(await crypto.sha256(verifier)) };
}

/** A fresh random value for `state`, `nonce` or a flow id: 32 random bytes, base64url. */
export const freshValue = (crypto: Crypto): string => base64Url(crypto.randomBytes(32));
