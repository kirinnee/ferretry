import type { HostKeyPair } from '../../../host/link/lib/redeem.ts';
import { toBase64Url } from '../../../host/session/index.ts';

/** An Ed25519 host key as a host holds it: the public half to register, and a signer. */
export async function newHostKeyPair(): Promise<HostKeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  return {
    spki: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))),
    sign: async message =>
      new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
  };
}
