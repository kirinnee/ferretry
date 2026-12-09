import type { Crypto } from '../lib/ports.ts';

/** Randomness, SHA-256 and a UUIDv4 from the runtime's WebCrypto. */
export const webCrypto: Crypto = {
  randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
  sha256: async text => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  uuid: () => crypto.randomUUID(),
};
