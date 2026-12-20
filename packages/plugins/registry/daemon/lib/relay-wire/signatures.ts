/** TODO(kernel contract): IdentitySigner.signRegistry, the approved kernel shape. */
import { registryCanonicalText } from '../../../contract/wire/index.ts';
import { utf8Bytes, toBase64Url } from './kernel-wire/index.ts';
import type { LinkStoreRequestContext, SignedLinkStoreRequest } from './registry-wire/link-store.ts';
import type { SessionCrypto as RelayCrypto } from './kernel-wire/index.ts';
import {
  SharedRegistryManifestSchema,
  SharedRegistryItemVersionsSchema,
  SharedRegistryLinkSchema,
} from '../../../contract/wire/index.ts';
import type {
  SharedRegistryManifest,
  SharedRegistryItemVersions,
  SharedRegistryLink,
  SignedRegistryManifest,
  SignedRegistryItemVersions,
  SignedRegistryLink,
} from '../../../contract/wire/index.ts';
export interface RegistrySigningIdentity {
  readonly daemonId: string;
  readonly signer: {
    signRegistry(input: {
      readonly kind: 'manifest' | 'versions' | 'link';
      readonly canonical: Uint8Array;
    }): Promise<{ readonly daemonId: string; readonly publicKey: string; readonly signature: string }>;
    /** TODO(kernel contract): the fixed upload/delete/status labels; the kernel supplies its identity. */
    signLinkStoreRequest?(input: {
      readonly host: string;
      readonly nonce: Uint8Array;
      readonly canonicalBody: Uint8Array;
    }): Promise<{ readonly daemonId: string; readonly publicKey: string; readonly signature: string }>;
  };
}

export async function signLinkStoreRequest(
  _crypto: RelayCrypto,
  identity: RegistrySigningIdentity,
  context: LinkStoreRequestContext,
): Promise<SignedLinkStoreRequest> {
  if (context.daemonId !== identity.daemonId) throw new Error('A machine signs only its own link-store requests.');
  const body = registryCanonicalText(context.body);
  if (!body.ok || identity.signer.signLinkStoreRequest === undefined)
    throw new Error('The link-store request signer is unavailable.');
  const signed = await identity.signer.signLinkStoreRequest({
    host: context.host,
    nonce: context.nonce,
    canonicalBody: utf8Bytes(body.text),
  });
  if (signed.daemonId !== identity.daemonId) throw new Error('The link-store request signer changed identity.');
  return { ...signed, nonce: toBase64Url(context.nonce) };
}
type RegistryVerificationRefusal =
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

const canonicalBytes = (document: unknown): Uint8Array | null => {
  const canonical = registryCanonicalText(document);
  return canonical.ok ? utf8Bytes(canonical.text) : null;
};

export async function signRegistryManifest(
  _crypto: RelayCrypto,
  identity: RegistrySigningIdentity,
  manifest: SharedRegistryManifest,
): Promise<RegistryVerification<SignedRegistryManifest>> {
  // Parsed here, so a typed object carrying anything the schema refuses is never signed: every reader
  // would refuse it, and the publisher would have signed something it cannot show anyone.
  const parsed = SharedRegistryManifestSchema.safeParse(manifest);
  if (!parsed.success)
    return refuse(
      'manifest_invalid',
      `This registry cannot be signed: ${parsed.error.issues[0]?.message ?? 'it is malformed'}.`,
    );
  if (manifest.publisher !== identity.daemonId)
    return refuse('signature_invalid', 'A machine signs only registries it publishes itself.');
  const canonical = canonicalBytes(manifest);
  if (canonical === null)
    return refuse('not_canonical', 'This registry has no one canonical spelling, so it cannot be signed.');
  const signature = await identity.signer.signRegistry({ kind: 'manifest', canonical });
  if (signature.daemonId !== identity.daemonId)
    return refuse('signature_invalid', 'This machine signs only for itself.');
  return { ok: true, value: { manifest, spki: signature.publicKey, sig: signature.signature } };
}

export async function signRegistryItemVersions(
  _crypto: RelayCrypto,
  identity: RegistrySigningIdentity,
  versions: SharedRegistryItemVersions,
): Promise<RegistryVerification<SignedRegistryItemVersions>> {
  const parsed = SharedRegistryItemVersionsSchema.safeParse(versions);
  if (!parsed.success)
    return refuse(
      'manifest_invalid',
      `This version list cannot be signed: ${parsed.error.issues[0]?.message ?? 'it is malformed'}.`,
    );
  if (versions.publisher !== identity.daemonId)
    return refuse('signature_invalid', 'A machine signs only version lists for registries it publishes itself.');
  const canonical = canonicalBytes(versions);
  if (canonical === null)
    return refuse('not_canonical', 'This version list has no one canonical spelling, so it cannot be signed.');
  const signature = await identity.signer.signRegistry({ kind: 'versions', canonical });
  if (signature.daemonId !== identity.daemonId)
    return refuse('signature_invalid', 'This machine signs only for itself.');
  return { ok: true, value: { versions, spki: signature.publicKey, sig: signature.signature } };
}

export async function signRegistryLink(
  _crypto: RelayCrypto,
  identity: RegistrySigningIdentity,
  link: SharedRegistryLink,
): Promise<RegistryVerification<SignedRegistryLink>> {
  const parsed = SharedRegistryLinkSchema.safeParse(link);
  if (!parsed.success)
    return refuse(
      'manifest_invalid',
      `This link cannot be signed: ${parsed.error.issues[0]?.message ?? 'it is malformed'}.`,
    );
  if (link.publisher !== identity.daemonId)
    return refuse('signature_invalid', 'A machine signs only links it publishes itself.');
  const canonical = canonicalBytes(link);
  if (canonical === null)
    return refuse('not_canonical', 'This link has no one canonical spelling, so it cannot be signed.');
  const signature = await identity.signer.signRegistry({ kind: 'link', canonical });
  if (signature.daemonId !== identity.daemonId)
    return refuse('signature_invalid', 'This machine signs only for itself.');
  return { ok: true, value: { link, spki: signature.publicKey, sig: signature.signature } };
}
