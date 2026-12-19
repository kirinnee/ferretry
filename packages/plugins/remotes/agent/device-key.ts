import type { PrivateKeyHandle, WebCryptoRelayCrypto } from '@ferretry/app/pair-client';

/** base64url, no padding: the encoding the key file and the wire share. */
export const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'base64url'));

/** A fresh device key: its public half, the PKCS#8 bytes for the key file, and a handle that signs but cannot be exported. */
export interface DeviceKey {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly handle: PrivateKeyHandle;
}

/**
 * Generates an Ed25519 key. It is extractable for exactly one export (the bytes the key file keeps); everything that signs
 * with it afterwards uses the re-imported non-extractable handle, so no later code path can read the key out of memory.
 */
export async function generateDeviceKey(subtle: SubtleCrypto, crypto: WebCryptoRelayCrypto): Promise<DeviceKey> {
  const pair = (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as unknown as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  const publicKey = toBase64Url(new Uint8Array(await subtle.exportKey('spki', pair.publicKey)));
  return { publicKey, privateKey: toBase64Url(pkcs8), handle: await handleFromPkcs8(subtle, crypto, pkcs8) };
}

/** The signing handle for a stored private key, non-extractable. */
async function handleFromPkcs8(
  subtle: SubtleCrypto,
  crypto: WebCryptoRelayCrypto,
  pkcs8: Uint8Array<ArrayBuffer>,
): Promise<PrivateKeyHandle> {
  return crypto.deviceKeyHandle(await subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']));
}

/** The non-extractable signing handle for a stored private key (PKCS#8, base64url): what `fyw run` proves each session with. */
export async function deviceKeyHandle(
  subtle: SubtleCrypto,
  crypto: WebCryptoRelayCrypto,
  privateKey: string,
): Promise<PrivateKeyHandle> {
  return await handleFromPkcs8(subtle, crypto, fromBase64Url(privateKey));
}
