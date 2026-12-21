/**
 * CHECKING A SIGNED REGISTRY IN THE BROWSER (docs/registry.md § Signed manifests). The verifying half of the daemon's
 * `registry-signature.ts`, byte for byte below this comment, over the app's own crypto: the subscriber's app checks
 * before it shows anything, and its own daemon checks AGAIN before it installs. What a valid signature proves is
 * narrow: these bytes came from the machine with this fingerprint.
 *
 * TODO(kernel contract): a copy, like the daemon's and the Worker's, until the pure wire exports land.
 */
import {
  registryLinkSignedBytes,
  LINK_ITEM_REGISTRY_ID,
  type SharedRegistryLink,
  type SharedRegistryLinkBundle,
  type RegistryDigest,
  registryCanonicalText,
  registryDigestOf,
  registryManifestSignedBytes,
  registryVersionsSignedBytes,
  type SharedRegistryFile,
  type SharedRegistryItem,
  type SharedRegistryItemVersions,
  type SharedRegistryManifest,
  type SharedRegistryManifestEntry,
  type SignedRegistryItemVersions,
  type SignedRegistryManifest,
} from '../../contract/wire/index.ts';
import { fromBase64Url, toBase64Url, type RelayCrypto } from '@ferretry/app';

const ED25519_SPKI_BYTES = 44;
const ED25519_SIGNATURE_BYTES = 64;
const DAEMON_ID_PREFIX = 'fy_daemon_';
const DAEMON_ID = /^fy_daemon_[A-Za-z0-9_-]{43}$/u;

const utf8Bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const fromBase64UrlFixed = (text: string, length: number): Uint8Array | null => {
  const bytes = fromBase64Url(text);
  return bytes !== null && bytes.length === length ? bytes : null;
};

/** Does this public key belong to the daemon the document names? Compared as the identifier string. */
async function publicKeyMatchesDaemonId(
  crypto: RelayCrypto,
  publicKeySpki: Uint8Array,
  daemonId: string,
): Promise<boolean> {
  if (!DAEMON_ID.test(daemonId) || publicKeySpki.length !== ED25519_SPKI_BYTES) return false;
  return `${DAEMON_ID_PREFIX}${toBase64Url(await crypto.sha256(publicKeySpki))}` === daemonId;
}

/** Why a registry did not verify. Each is a different sentence for the person. */
export type RegistryVerificationRefusal =
  | 'signature_invalid'
  | 'item_mismatch'
  | 'not_canonical'
  | 'manifest_invalid'
  | 'link_mismatch'
  | 'link_stale';

export type RegistryVerification<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: RegistryVerificationRefusal; readonly reason: string };

const refuse = <T>(refusal: RegistryVerificationRefusal, reason: string): RegistryVerification<T> => ({
  ok: false,
  refusal,
  reason,
});

/** The canonical bytes of a document, or `null` when it has no one spelling. */
const canonicalBytes = (document: unknown): Uint8Array | null => {
  const canonical = registryCanonicalText(document);
  return canonical.ok ? utf8Bytes(canonical.text) : null;
};

/** An item's canonical text with its digest and size: the one place they are derived. `null` when it has no one spelling. */
export async function registryItemCanonical(
  crypto: RelayCrypto,
  item: SharedRegistryItem,
): Promise<{ readonly text: string; readonly digest: RegistryDigest; readonly size: number } | null> {
  const canonical = registryCanonicalText(item);
  if (!canonical.ok) return null;
  const bytes = utf8Bytes(canonical.text);
  return { text: canonical.text, digest: registryDigestOf(await crypto.sha256(bytes)), size: bytes.length };
}

/** An item's digest and canonical size: what its manifest line must say. `null` when it has no one spelling. */
export async function registryItemDigest(
  crypto: RelayCrypto,
  item: SharedRegistryItem,
): Promise<{ readonly digest: RegistryDigest; readonly size: number } | null> {
  const copy = await registryItemCanonical(crypto, item);
  return copy === null ? null : { digest: copy.digest, size: copy.size };
}

/** What a manifest signature signs, for this manifest. */
async function manifestSignedBytes(crypto: RelayCrypto, manifest: SharedRegistryManifest): Promise<Uint8Array | null> {
  const bytes = canonicalBytes(manifest);
  return bytes === null ? null : registryManifestSignedBytes(await crypto.sha256(bytes));
}

/**
 * Check a signed manifest: its key hashes to the publisher it names, and the signature holds over the
 * manifest's canonical JSON under the registry label. Answers the manifest only when both do.
 */
export async function verifySignedRegistryManifest(
  crypto: RelayCrypto,
  signed: SignedRegistryManifest,
): Promise<RegistryVerification<SharedRegistryManifest>> {
  const spki = fromBase64UrlFixed(signed.spki, ED25519_SPKI_BYTES);
  const sig = fromBase64UrlFixed(signed.sig, ED25519_SIGNATURE_BYTES);
  // No name from the manifest in this sentence: nothing in it is trusted until the signature holds.
  const notSigned = 'This registry was not signed by the machine it names.';
  if (spki === null || sig === null) return refuse('signature_invalid', notSigned);
  if (!(await publicKeyMatchesDaemonId(crypto, spki, signed.manifest.publisher)))
    return refuse('signature_invalid', notSigned);
  const bytes = await manifestSignedBytes(crypto, signed.manifest);
  if (bytes === null)
    return refuse('not_canonical', 'This registry has no one canonical spelling, so it cannot be checked.');
  if (!(await crypto.verifyEd25519(spki, sig, bytes))) return refuse('signature_invalid', notSigned);
  return { ok: true, value: signed.manifest };
}

/**
 * Check one item against a manifest that ALREADY VERIFIED: same publisher and registry, the version,
 * kind and name its line lists, and the digest and size of exactly these bytes. Answers that line.
 */
export async function verifyRegistryItem(
  crypto: RelayCrypto,
  manifest: SharedRegistryManifest,
  item: SharedRegistryItem,
): Promise<RegistryVerification<SharedRegistryManifestEntry>> {
  const entry = manifest.items.find(candidate => candidate.itemId === item.itemId);
  const mismatch = `${item.name} is not the item ${manifest.name} lists, so it was not used.`;
  if (
    entry === undefined ||
    item.publisher !== manifest.publisher ||
    item.registryId !== manifest.registryId ||
    entry.version !== item.itemVersion ||
    entry.kind !== item.kind ||
    entry.name !== item.name ||
    entry.summary !== item.summary ||
    entry.harness !== item.harness
  )
    return refuse('item_mismatch', mismatch);
  const measured = await registryItemDigest(crypto, item);
  if (measured === null)
    return refuse('not_canonical', `${item.name} has no one canonical spelling, so it cannot be checked.`);
  if (measured.digest !== entry.digest || measured.size !== entry.size) return refuse('item_mismatch', mismatch);
  return { ok: true, value: entry };
}

/** A whole registry file: the manifest's signature, then every item it carries. */
export async function verifySharedRegistryFile(
  crypto: RelayCrypto,
  file: SharedRegistryFile,
): Promise<RegistryVerification<SharedRegistryManifest>> {
  const manifest = await verifySignedRegistryManifest(crypto, file.signedManifest);
  if (!manifest.ok) return manifest;
  for (const item of file.items) {
    const checked = await verifyRegistryItem(crypto, manifest.value, item);
    if (!checked.ok) return checked;
  }
  return manifest;
}

// ── The signed version list of one item in one registry ───────────────────────────────────────────

/** What a version-list signature signs, for this list. */
async function versionsSignedBytes(
  crypto: RelayCrypto,
  versions: SharedRegistryItemVersions,
): Promise<Uint8Array | null> {
  const bytes = canonicalBytes(versions);
  return bytes === null ? null : registryVersionsSignedBytes(await crypto.sha256(bytes));
}
/**
 * Check a signed version list on its own: its key hashes to the publisher it names, and the signature
 * holds over its canonical JSON under the version-list label (a manifest signature never does).
 */
export async function verifySignedRegistryItemVersions(
  crypto: RelayCrypto,
  signed: SignedRegistryItemVersions,
): Promise<RegistryVerification<SharedRegistryItemVersions>> {
  const spki = fromBase64UrlFixed(signed.spki, ED25519_SPKI_BYTES);
  const sig = fromBase64UrlFixed(signed.sig, ED25519_SIGNATURE_BYTES);
  const notSigned = 'This version list was not signed by the machine it names.';
  if (spki === null || sig === null) return refuse('signature_invalid', notSigned);
  if (!(await publicKeyMatchesDaemonId(crypto, spki, signed.versions.publisher)))
    return refuse('signature_invalid', notSigned);
  const bytes = await versionsSignedBytes(crypto, signed.versions);
  if (bytes === null)
    return refuse('not_canonical', 'This version list has no one canonical spelling, so it cannot be checked.');
  if (!(await crypto.verifyEd25519(spki, sig, bytes))) return refuse('signature_invalid', notSigned);
  return { ok: true, value: signed.versions };
}

/**
 * Check one item against a manifest that ALREADY VERIFIED and the signed version list that goes with it:
 * the same key signed both, the list is for this registry and item at the manifest's revision and instant,
 * its current version and digest are the manifest line's, and the item is exactly the version it offers.
 * Answers the offered line.
 */
export async function verifyRegistryItemAgainstVersions(
  crypto: RelayCrypto,
  manifest: SharedRegistryManifest,
  manifestSpki: string,
  signedVersions: SignedRegistryItemVersions,
  item: SharedRegistryItem,
): Promise<RegistryVerification<SharedRegistryItemVersions['offered'][number]>> {
  const mismatch = `${item.name} is not a version ${manifest.name} offers, so it was not used.`;
  if (signedVersions.spki !== manifestSpki)
    return refuse('signature_invalid', 'This version list was not signed by the machine that signed the registry.');
  const checked = await verifySignedRegistryItemVersions(crypto, signedVersions);
  if (!checked.ok) return checked;
  const list = checked.value;
  const line = manifest.items.find(candidate => candidate.itemId === list.itemId);
  const currentOffered = list.offered.find(offered => offered.version === list.current);
  if (
    list.publisher !== manifest.publisher ||
    list.registryId !== manifest.registryId ||
    line === undefined ||
    list.revision !== manifest.revision ||
    list.issuedAt !== manifest.issuedAt ||
    list.current !== line.version ||
    currentOffered?.digest !== line.digest ||
    currentOffered.size !== line.size ||
    currentOffered.summary !== line.summary
  )
    return refuse('item_mismatch', mismatch);
  const offered = list.offered.find(candidate => candidate.version === item.itemVersion);
  if (
    offered === undefined ||
    item.itemId !== list.itemId ||
    item.publisher !== manifest.publisher ||
    item.registryId !== manifest.registryId ||
    item.kind !== line.kind ||
    item.name !== line.name ||
    item.harness !== line.harness ||
    item.summary !== offered.summary
  )
    return refuse('item_mismatch', mismatch);
  const measured = await registryItemDigest(crypto, item);
  if (measured === null)
    return refuse('not_canonical', `${item.name} has no one canonical spelling, so it cannot be checked.`);
  if (measured.digest !== offered.digest || measured.size !== offered.size) return refuse('item_mismatch', mismatch);
  return { ok: true, value: offered };
}

// ── A link: one signed item, shared as a URL ─────────────────────────────────────────────────────

/** TODO(kernel contract): same link verification as the Worker, pending pure wire exports. */
const LINK_CLOCK_SKEW_MS = 5 * 60 * 1000;
async function linkSignedBytes(crypto: RelayCrypto, link: SharedRegistryLink): Promise<Uint8Array | null> {
  const bytes = canonicalBytes(link);
  return bytes === null ? null : registryLinkSignedBytes(await crypto.sha256(bytes));
}

/** What a reader already knows about a link before it opens it: the URL's fingerprint and ids, the envelope's sequence. */
interface ExpectedLink {
  /** The `fp` of the URL. */
  readonly publisher: string;
  /** The `b` of the URL. */
  readonly bundleId: string;
  /** The sequence in the envelope's clear header, which its AAD has already authenticated. */
  readonly sequence: number;
  /** The reader's clock. When given, a copy past its end is refused. */
  readonly now?: Date;
}

/**
 * Check an opened link bundle. In this order, and nothing from the bundle is shown before all of it holds:
 *
 * 1. the key hashes to the publisher the document names, and the signature holds under the link label;
 * 2. that publisher is the one the URL named, and the document is for this bundle id and this sequence;
 * 3. the item is exactly the one the document describes: publisher, placeholder registry, id, version, kind,
 *    name, summary, harness, and the digest and size of these bytes;
 * 4. when the reader's clock is given, the copy has not ended (with five minutes of skew).
 *
 * No sentence names anything from the bundle until the signature has held.
 */
export async function verifyLinkBundle(
  crypto: RelayCrypto,
  bundle: SharedRegistryLinkBundle,
  expected: ExpectedLink,
): Promise<RegistryVerification<{ readonly link: SharedRegistryLink; readonly item: SharedRegistryItem }>> {
  const { link } = bundle.signedLink;
  const spki = fromBase64UrlFixed(bundle.signedLink.spki, ED25519_SPKI_BYTES);
  const sig = fromBase64UrlFixed(bundle.signedLink.sig, ED25519_SIGNATURE_BYTES);
  const notSigned = 'This link was not signed by the machine it names.';
  if (spki === null || sig === null) return refuse('signature_invalid', notSigned);
  if (!(await publicKeyMatchesDaemonId(crypto, spki, link.publisher))) return refuse('signature_invalid', notSigned);
  const signed = await linkSignedBytes(crypto, link);
  if (signed === null)
    return refuse('not_canonical', 'This link has no one canonical spelling, so it cannot be checked.');
  if (!(await crypto.verifyEd25519(spki, sig, signed))) return refuse('signature_invalid', notSigned);

  if (
    link.publisher !== expected.publisher ||
    link.bundleId !== expected.bundleId ||
    link.sequence !== expected.sequence
  )
    return refuse('link_mismatch', 'This link is not the one its address names, so it was not used.');

  const { item } = bundle;
  const mismatch = `${item.name} is not the item this link says it carries, so it was not used.`;
  if (
    item.publisher !== link.publisher ||
    item.registryId !== LINK_ITEM_REGISTRY_ID ||
    item.itemId !== link.item.itemId ||
    item.itemVersion !== link.item.version ||
    item.kind !== link.item.kind ||
    item.name !== link.item.name ||
    item.summary !== link.item.summary ||
    item.harness !== link.item.harness
  )
    return refuse('item_mismatch', mismatch);
  const measured = await registryItemDigest(crypto, item);
  if (measured === null)
    return refuse('not_canonical', `${item.name} has no one canonical spelling, so it cannot be checked.`);
  if (measured.digest !== link.item.digest || measured.size !== link.item.size)
    return refuse('item_mismatch', mismatch);

  if (expected.now !== undefined && expected.now.getTime() > Date.parse(link.notAfter) + LINK_CLOCK_SKEW_MS)
    return refuse('link_stale', 'This link has ended. Ask the person who sent it for a new one.');
  return { ok: true, value: { link, item } };
}
