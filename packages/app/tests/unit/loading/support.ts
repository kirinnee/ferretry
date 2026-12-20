import { type RegistrySignatureKind, registrySignedBytes } from '@ferretry/kernel/wire';
import { canonicalJson } from '@ferretry/std';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { toBase64Url } from '../../../src/session/wire/binary.ts';
import { daemonIdFromPublicKey } from '../../../src/session/wire/identity.ts';
import type { PluginListEntry } from '../../../src/loading/plugin-list.ts';

/** A real Ed25519 daemon identity made for one test: nothing here is a real key. */
export interface TestDaemon {
  readonly daemonId: string;
  readonly publicKey: string;
  sign(document: object): Promise<string>;
  list(entries: readonly PluginListEntry[], overrides?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export const crypto = new WebCryptoRelayCrypto();

/** `kind` is the catalog label the daemon signs under: a plugin list unless a test asks for another. */
export async function makeDaemon(kind: RegistrySignatureKind = 'plugin-list'): Promise<TestDaemon> {
  const pair = (await globalThis.crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', pair.publicKey));
  const daemonId = (await daemonIdFromPublicKey(crypto, spki)) as string;
  const sign = async (document: object): Promise<string> => {
    const canonical = canonicalJson(document);
    if (!canonical.ok) throw new Error(canonical.reason);
    const digest = await crypto.sha256(new TextEncoder().encode(canonical.text));
    const signature = await globalThis.crypto.subtle.sign(
      'Ed25519',
      pair.privateKey,
      registrySignedBytes(kind, digest) as Uint8Array<ArrayBuffer>,
    );
    return toBase64Url(new Uint8Array(signature));
  };
  return {
    daemonId,
    publicKey: toBase64Url(spki),
    sign,
    list: async (entries, overrides = {}) => {
      const document = { daemonId, signedAt: '2026-12-17T20:00:00.000Z', entries, ...overrides };
      return { ...document, publicKey: toBase64Url(spki), signature: await sign(document) };
    },
  };
}

export const HASH_A = 'a'.repeat(64);
export const HASH_B = 'b'.repeat(64);

export const entry = (id: string, over: Partial<PluginListEntry> = {}): PluginListEntry => ({
  id,
  version: '1.0.0',
  origin: 'added',
  core: false,
  chatSet: false,
  state: 'running',
  ...over,
});

export const withClient = (id: string, hash: string): Pick<PluginListEntry, 'client'> => ({
  client: { hash, url: `/v1/plugins/${id}/client/${hash}.js` },
});

export const hex = async (bytes: Uint8Array): Promise<string> =>
  Array.from(await crypto.sha256(bytes), b => b.toString(16).padStart(2, '0')).join('');
