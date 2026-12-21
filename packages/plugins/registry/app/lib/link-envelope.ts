/** The existing FYL1 envelope over the browser's standard crypto adapter; no new cryptographic format. */
import { fromBase64Url, toBase64Url, type RelayCrypto } from '@ferretry/app';
import {
  registryCanonicalText,
  SharedRegistryLinkBundleSchema,
  type RegistryLinkSeed,
  type SharedRegistryLinkBundle,
} from '../../contract/wire/index.ts';
import { verifyLinkBundle } from './registry-signature.ts';

export const LINK_DOWNLOAD_MAX_BYTES = 3 * 1024 * 1024;
const bad = (): never => {
  throw new Error('This copy could not be verified. Nothing was installed.');
};
const fixed = (value: string, length: number): Uint8Array => {
  const bytes = fromBase64Url(value);
  return bytes !== null && bytes.length === length ? bytes : bad();
};
const utf8 = (value: string) => new TextEncoder().encode(value);

export async function browserLinkToken(crypto: RelayCrypto, seed: RegistryLinkSeed): Promise<string> {
  return toBase64Url(
    await crypto.deriveKey(fixed(seed.key, 32), fixed(seed.bundleId, 16), 'ferretry-link-fetch-v1', 32),
  );
}

export async function openBrowserLink(
  crypto: RelayCrypto,
  seed: RegistryLinkSeed,
  bytes: Uint8Array,
  now: number,
): Promise<SharedRegistryLinkBundle> {
  if (bytes.length < 20 + 16_384 + 16 || bytes.length > LINK_DOWNLOAD_MAX_BYTES) return bad();
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'FYL1') {
    if (new TextDecoder().decode(bytes.subarray(0, 3)) === 'FYL')
      throw new Error('This link was made by a newer Ferretry. Update Ferretry to open it.');
    return bad();
  }
  const sequence = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, false);
  if (sequence === 0) return bad();
  const id = fixed(seed.bundleId, 16);
  const sequenceBytes = bytes.subarray(4, 8);
  const label = utf8('ferretry-link-envelope-v1');
  const aad = new Uint8Array(label.length + 1 + 16 + 4);
  aad.set(label);
  aad.set(id, label.length + 1);
  aad.set(sequenceBytes, label.length + 17);
  const key = await crypto.deriveKey(fixed(seed.key, 32), id, `ferretry-link-bundle-key-v1/${sequence}`, 32);
  const plain = await crypto.open(key, bytes.subarray(8, 20), aad, bytes.subarray(20));
  if (plain === null || plain.length === 0 || plain.length % 16_384 !== 0) return bad();
  const length = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0, false);
  const end = length + 4;
  if (
    length === 0 ||
    end > plain.length ||
    plain.length - end >= 16_384 ||
    plain.subarray(end).some(byte => byte !== 0)
  )
    return bad();
  let text: string;
  let bundle: SharedRegistryLinkBundle;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain.subarray(4, end));
    bundle = SharedRegistryLinkBundleSchema.parse(JSON.parse(text));
  } catch {
    return bad();
  }
  const canonical = registryCanonicalText(bundle);
  if (!canonical.ok || canonical.text !== text) return bad();
  const verified = await verifyLinkBundle(crypto, bundle, {
    publisher: seed.publisher,
    bundleId: seed.bundleId,
    sequence,
    now: new Date(now),
  });
  if (!verified.ok) return bad();
  return bundle;
}
