/**
 * HOST LINK SESSIONS: the record a Tail host (or any hosted process on another machine) opens a session with
 * (docs/relay-protocol.md §18).
 *
 * A host link is a long stream session that carries the process bus (docs/process-bus.md) as sealed `bytes` data
 * records. It is a session MODE of its own, because what proves the holder is a HOST key, not a person's device key:
 *
 * ```
 * link  = Ed25519(host key, "ferretry-host-link-auth-v1"  ‖ 0x00 ‖ TH ‖ LP("link") ‖ LP(linkId) ‖ LP(appSession))
 * renew = Ed25519(host key, "ferretry-host-link-renew-v1" ‖ 0x00 ‖ TH ‖ LP(nonce))
 * ```
 *
 * Each field enters as its base64url TEXT, as every other proof in §6 does, and `TH` binds the session, so a captured
 * proof verifies for no other session. One label per act: a link proof can never be read as a device, member or
 * pairing proof, or the reverse. WHICH keys the daemon accepts is the `link` session mode's (the gate's host
 * identity, FT-5); this module is only the shared wire both ends parse with.
 */
import { z } from 'zod';
import { concatBytes, lengthPrefixed, utf8Bytes } from './binary.ts';
import { SESSION_PROTOCOL_ID } from './constants.ts';
import { AppSessionSchema, DeviceProofSchema } from './proofs.ts';

export const HOST_LINK_AUTH_LABEL = 'ferretry-host-link-auth-v1' as const;
export const HOST_LINK_RENEW_LABEL = 'ferretry-host-link-renew-v1' as const;

/** The `t` a link proof signs, so the label and the record agree on what the session is for. */
export const HOST_LINK_SESSION_KIND = 'link' as const;

/** What a link id may be: the id the host key was registered under, text only. */
export const LINK_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/u;

const labelled = (label: string, transcriptHash: Uint8Array, fields: readonly string[]): Uint8Array =>
  concatBytes([
    utf8Bytes(label),
    new Uint8Array([0]),
    transcriptHash,
    ...fields.map(field => lengthPrefixed(utf8Bytes(field))),
  ]);

/** `"ferretry-host-link-auth-v1" ‖ 0x00 ‖ TH ‖ LP("link") ‖ LP(linkId) ‖ LP(appSession)` */
export function linkAuthMessage(transcriptHash: Uint8Array, linkId: string, appSession: string): Uint8Array {
  return labelled(HOST_LINK_AUTH_LABEL, transcriptHash, [HOST_LINK_SESSION_KIND, linkId, appSession]);
}

/** `"ferretry-host-link-renew-v1" ‖ 0x00 ‖ TH ‖ LP(nonce as its base64url text)` */
export function linkRenewMessage(transcriptHash: Uint8Array, nonce: string): Uint8Array {
  return labelled(HOST_LINK_RENEW_LABEL, transcriptHash, [nonce]);
}

/**
 * `link`: the credential record of a host link. It commits the session to carrying one bus and nothing else; no
 * request, no second stream and no second credential can follow on it.
 */
export const LinkRecordSchema = z.strictObject({
  t: z.literal('link'),
  protocol: z.literal(SESSION_PROTOCOL_ID),
  linkId: z.string().regex(LINK_ID_PATTERN, 'invalid link id'),
  appSession: AppSessionSchema,
  proof: DeviceProofSchema,
});
export type LinkRecord = z.infer<typeof LinkRecordSchema>;
