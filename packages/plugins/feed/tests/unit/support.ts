/** A feed signed with a key made for the test: the product compiles none in, so every test injects its own. */
import { feedSignedBytes, type SignedFeed } from '../../contract/index.ts';
import { toBase64Url } from '@ferretry/std/sealing';

export const NOW = Date.parse('2026-12-11T12:00:00.000Z');
export const DAY = 24 * 60 * 60 * 1000;

export interface TestKey {
  readonly spki: string;
  readonly keyId: string;
  sign(feed: unknown): Promise<string>;
}

export async function testKey(): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)) as Uint8Array<ArrayBuffer>;
  return {
    spki: toBase64Url(spki),
    keyId: toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', spki))),
    async sign(feed) {
      const bytes = feedSignedBytes(feed);
      if (!bytes.ok) throw new Error(bytes.error);
      return toBase64Url(
        new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new Uint8Array(bytes.value))),
      );
    },
  };
}

/** A well-formed raw feed document, with `overrides` laid over it. */
export function rawFeed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sequence: 5,
    issuedAt: new Date(NOW - 60_000).toISOString(),
    expires: new Date(NOW + 7 * DAY - 60_000).toISOString(),
    models: { anthropic: ['claude-fable-5-2'], openai: ['gpt-6.2-sol', 'gpt-6.1-sol'] },
    ...overrides,
  };
}

export async function signed(key: TestKey, feed: Record<string, unknown> = rawFeed()): Promise<SignedFeed> {
  return { keyId: key.keyId, signature: await key.sign(feed), feed };
}

export const body = (envelope: SignedFeed): string => JSON.stringify(envelope);
