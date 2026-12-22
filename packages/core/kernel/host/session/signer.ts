/**
 * The daemon identity's two outward signatures, offered to carriers as {@link IdentitySigner} on the session layer.
 *
 * Today the relay link signed its rendezvous claim and the tunnel provisioner its requests with the identity key in
 * hand (`signRendezvousClaim`, `signTunnelRequest`). In 5.0 the carriers are a plugin, so the key stays here and a
 * carrier can ask for exactly those two transcripts — built by the kernel, each with its own label — and nothing
 * else. A carrier still checks that the host it was challenged with is the one it dialled
 * (`claimContextForChallenge`); the signer refuses only what is malformed.
 */

import type {
  RegistrySignRequest,
  IdentitySigner,
  LinkStoreSignRequest,
  SignedLinkStoreSignature,
  SecretOfferSignRequest,
  RelocateOfferSignRequest,
  RelocateBundleSignRequest,
  SignedRelocateOffer,
  SignedSecretOffer,
  RelayClaimRequest,
  SignedRegistrySignature,
  SignedRelayClaim,
  SignedTunnelSignature,
  TunnelSignRequest,
} from '../../contract/session.ts';
import { fromBase64UrlFixed, toBase64Url } from './wire/binary.ts';
import { registrySignedBytes, isRegistrySignatureKind } from './wire/registry-signature.ts';
import { encodeClaim, signRendezvousClaim } from './wire/claim.ts';
import { NONCE_BYTES } from './wire/constants.ts';
import type { DaemonSigningKey } from './wire/crypto.ts';
import { linkStoreTranscript, parseLinkStoreRequestBody } from './wire/link-store.ts';
import { relocateOfferSignedBytes } from './wire/relocate-offer.ts';
import { relocateBundleSignedBytes } from './wire/relocate-bundle.ts';
import { secretOfferSignedBytes } from './wire/secret-offer.ts';
import { tunnelTranscript } from './wire/tunnel-request.ts';

function nonceBytes(nonce: string): Uint8Array {
  const bytes = typeof nonce === 'string' ? fromBase64UrlFixed(nonce, NONCE_BYTES) : null;
  if (bytes === null) throw new TypeError(`the nonce must be ${NONCE_BYTES} bytes of unpadded base64url`);
  return bytes;
}

function host(value: string): string {
  if (typeof value !== 'string' || value === '') throw new TypeError('the host must be named');
  return value;
}

const webCryptoSha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));

/**
 * The signer over the identity key. The key's private half stays inside `key.sign`; every signature it makes has a
 * fixed, kernel-owned label, and there is no `sign(bytes)`.
 */
export function createIdentitySigner(
  key: DaemonSigningKey,
  sha256: (bytes: Uint8Array) => Promise<Uint8Array> = webCryptoSha256,
): IdentitySigner {
  return Object.freeze({
    signRelocateBundle: async (request: RelocateBundleSignRequest): Promise<SignedRelocateOffer> => {
      for (const field of [request.offerId, request.targetDaemonId, request.expiresAt, request.ephemeralKey])
        if (typeof field !== 'string' || field === '') throw new TypeError('every bundle field must be named');
      if (
        request.v !== 1 ||
        !Number.isSafeInteger(request.chunks) ||
        request.chunks < 1 ||
        !Number.isSafeInteger(request.bytes) ||
        request.bytes < 0
      )
        throw new TypeError('invalid bundle bounds');
      const identityKey = toBase64Url(key.publicKeySpki);
      const signature = await key.sign(
        relocateBundleSignedBytes({ ...request, sourceDaemonId: key.daemonId, identityKey }),
      );
      return { daemonId: key.daemonId, identityKey, signature: toBase64Url(signature) };
    },
    sign: async (request: RelayClaimRequest): Promise<SignedRelayClaim> => {
      const context = { daemonId: key.daemonId, relayHost: host(request.host), challenge: nonceBytes(request.nonce) };
      const claim = encodeClaim(await signRendezvousClaim(key, context));
      return { daemonId: key.daemonId, publicKey: claim.publicKey, signature: claim.signature };
    },
    signTunnel: async (request: TunnelSignRequest): Promise<SignedTunnelSignature> => {
      if (request.action !== 'provision' && request.action !== 'release')
        throw new TypeError('the tunnel action must be provision or release');
      if (
        request.originPort !== undefined &&
        (!Number.isInteger(request.originPort) || request.originPort < 1 || request.originPort > 65_535)
      )
        throw new TypeError('the origin port must be a whole number from 1 to 65535');
      const nonce = nonceBytes(request.nonce);
      const signature = await key.sign(
        tunnelTranscript({
          action: request.action,
          daemonId: key.daemonId,
          host: host(request.host),
          nonce,
          ...(request.originPort === undefined ? {} : { originPort: request.originPort }),
        }),
      );
      return {
        daemonId: key.daemonId,
        publicKey: toBase64Url(key.publicKeySpki),
        nonce: toBase64Url(nonce),
        signature: toBase64Url(signature),
      };
    },
    signRegistry: async (request: RegistrySignRequest): Promise<SignedRegistrySignature> => {
      if (!isRegistrySignatureKind(request.kind))
        throw new TypeError('the catalog signature kind must be manifest, versions, link or plugin-list');
      if (!(request.canonical instanceof Uint8Array)) throw new TypeError('the canonical document must be bytes');
      const signature = await key.sign(registrySignedBytes(request.kind, await sha256(request.canonical)));
      return { daemonId: key.daemonId, publicKey: toBase64Url(key.publicKeySpki), signature: toBase64Url(signature) };
    },
    signLinkStoreRequest: async (request: LinkStoreSignRequest): Promise<SignedLinkStoreSignature> => {
      if (!(request.nonce instanceof Uint8Array) || request.nonce.length !== NONCE_BYTES)
        throw new TypeError(`the nonce must be ${NONCE_BYTES} bytes`);
      if (!(request.canonicalBody instanceof Uint8Array)) throw new TypeError('the request body must be bytes');
      const body = parseLinkStoreRequestBody(request.canonicalBody);
      if (body === undefined)
        throw new TypeError('the link-store request must be exactly an upload, a delete or a status');
      const signature = await key.sign(
        linkStoreTranscript({ daemonId: key.daemonId, host: host(request.host), nonce: request.nonce, body }),
      );
      return { daemonId: key.daemonId, publicKey: toBase64Url(key.publicKeySpki), signature: toBase64Url(signature) };
    },
    signSecretOffer: async (request: SecretOfferSignRequest): Promise<SignedSecretOffer> => {
      for (const field of [
        request.importId,
        request.publicKey,
        request.expiresAt,
        request.sourceDaemonId,
        request.scope,
      ])
        if (typeof field !== 'string' || field === '') throw new TypeError('every offer field must be named');
      if (request.names.some(name => typeof name !== 'string' || name === ''))
        throw new TypeError(
          'every name an offer is for must be a non-empty string (the list itself may be empty: a copy of accounts alone)',
        );
      if (!Number.isInteger(request.v)) throw new TypeError('the offer version must be a whole number');
      const identityKey = toBase64Url(key.publicKeySpki);
      const fields = {
        v: request.v,
        importId: request.importId,
        daemonId: key.daemonId,
        identityKey,
        publicKey: request.publicKey,
        expiresAt: request.expiresAt,
        sourceDaemonId: request.sourceDaemonId,
        scope: request.scope,
        names: request.names,
      };
      const signature = await key.sign(secretOfferSignedBytes(fields));
      return { daemonId: key.daemonId, identityKey, signature: toBase64Url(signature) };
    },
    signRelocateOffer: async (request: RelocateOfferSignRequest): Promise<SignedRelocateOffer> => {
      for (const field of [request.offerId, request.publicKey, request.expiresAt])
        if (typeof field !== 'string' || field === '') throw new TypeError('every offer field must be named');
      if (!Number.isInteger(request.v)) throw new TypeError('the offer version must be a whole number');
      const identityKey = toBase64Url(key.publicKeySpki);
      const signature = await key.sign(
        relocateOfferSignedBytes({
          v: request.v,
          offerId: request.offerId,
          daemonId: key.daemonId,
          identityKey,
          publicKey: request.publicKey,
          expiresAt: request.expiresAt,
        }),
      );
      return { daemonId: key.daemonId, identityKey, signature: toBase64Url(signature) };
    },
  });
}

/**
 * Which plugins may ask for which signature through `kernel.signer` (a security path, like a hook's takers): the
 * carriers' claim and tunnel signatures are Connections', catalog signatures are Registry'. Any other caller is
 * refused before the key is touched.
 */
export const SIGNER_USERS = Object.freeze({
  sign: ['connections'],
  signTunnel: ['connections'],
  signRegistry: ['registry', 'plugin-host'],
  signLinkStoreRequest: ['registry'],
  signSecretOffer: ['vault'],
  signRelocateOffer: ['relocate'],
  signRelocateBundle: ['relocate'],
} as const satisfies Record<keyof IdentitySigner, readonly string[]>);

/** The signer as one plugin receives it: each method refuses (`TypeError`) unless {@link SIGNER_USERS} names it. */
export function signerFor(plugin: string, signer: IdentitySigner): IdentitySigner {
  const allowed = (method: keyof IdentitySigner): void => {
    if (!(SIGNER_USERS[method] as readonly string[]).includes(plugin))
      throw new TypeError(`${plugin} may not ask the daemon identity for that signature.`);
  };
  return Object.freeze<IdentitySigner>({
    signRelocateBundle: async request => (allowed('signRelocateBundle'), await signer.signRelocateBundle(request)),
    sign: async request => (allowed('sign'), await signer.sign(request)),
    signTunnel: async request => (allowed('signTunnel'), await signer.signTunnel(request)),
    signRegistry: async request => {
      allowed('signRegistry');
      // The plugin list is Plugin Host's alone, and Plugin Host signs nothing else: the label keeps each kind apart,
      // and this keeps each kind with the plugin that owns it.
      if ((request.kind === 'plugin-list') !== (plugin === 'plugin-host'))
        throw new TypeError(`${plugin} may not ask the daemon identity for that signature.`);
      return await signer.signRegistry(request);
    },
    signLinkStoreRequest: async request => (
      allowed('signLinkStoreRequest'), await signer.signLinkStoreRequest(request)
    ),
    signSecretOffer: async request => (allowed('signSecretOffer'), await signer.signSecretOffer(request)),
    signRelocateOffer: async request => (allowed('signRelocateOffer'), await signer.signRelocateOffer(request)),
  });
}
