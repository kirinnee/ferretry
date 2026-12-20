/**
 * MEMBER SESSIONS: the records a registry member's browser opens a session with (docs/relay-protocol.md
 * §14 "Member sessions", docs/registry.md § Members).
 *
 * A member is a person the publisher shared registries with, not a paired device. Their browser holds a
 * non-extractable Ed25519 MEMBER key for this publisher and proves it the way a device proves its device
 * key — by signing this session's transcript hash — under labels of its OWN, so a member proof can never
 * be read as a device proof, a pairing proof, or the reverse:
 *
 * ```
 * join   = Ed25519(member key, "ferretry-member-join-v1"  ‖ 0x00 ‖ TH ‖ LP(memberKey) ‖ LP(boxKey))
 * member = Ed25519(member key, "ferretry-member-auth-v1"  ‖ 0x00 ‖ TH ‖ LP("member") ‖ LP(keyId) ‖ LP(appSession))
 * renew  = Ed25519(member key, "ferretry-member-renew-v1" ‖ 0x00 ‖ TH ‖ LP(nonce))
 * options = Ed25519(member key, "ferretry-member-join-options-v1" ‖ 0x00 ‖ TH ‖ LP(memberKey) ‖ LP(origin))
 * ```
 *
 * Each field enters as its base64url TEXT, as every other proof in §6 does. `TH` binds the session, so a
 * captured proof verifies for no other session.
 *
 * THREE RECORDS AT SEQUENCE 1, each committing its session to one job, added to §14's strict union:
 *
 * - `join` — one redemption of a share code, one sealed outcome (`joined` or the generic `join-refused`),
 *   then the session ends with `4440`. Never a path to serving: a browser that joined reconnects with
 *   `member`. A code for a person who already has a passkey also carries that person's passkey assertion.
 * - `join-options` — what a join of this code needs, spending nothing: the sealed answer is `join-open` (the
 *   first browser of a person, or an owner-approved new passkey: join with no proof), `join-challenge` (a
 *   WebAuthn challenge for one of the person's passkeys) or the generic `join-refused`. Then `4440`.
 * - `member` — a request session on the MEMBER route table (`/v1/shared/*`) and nothing else, with the
 *   same lease, renew and close rules a device's request session has.
 *
 * A `guest` record (public registries, design §2.8) is reserved for phase 4 and is not part of this union.
 * The publisher's side of every record is 2b's; this module is the shared wire both ends parse with.
 */
import { z } from 'zod';
import { concatBytes, fromBase64UrlFixed, isAllZero, lengthPrefixed, utf8Bytes } from './binary.ts';
import { SESSION_PROTOCOL_ID, X25519_PUBLIC_KEY_BYTES } from './constants.ts';
import { AppSessionSchema, DeviceKeySchema, DeviceProofSchema } from './proofs.ts';

/** One label per act, none shared with a device, a pairing, a handshake or a registry signature. */
export const MEMBER_JOIN_LABEL = 'ferretry-member-join-v1' as const;
export const MEMBER_AUTH_LABEL = 'ferretry-member-auth-v1' as const;
export const MEMBER_RENEW_LABEL = 'ferretry-member-renew-v1' as const;
export const MEMBER_JOIN_OPTIONS_LABEL = 'ferretry-member-join-options-v1' as const;

/** The `t` a member proof signs, so the label and the record agree on what the session is for. */
export const MEMBER_SESSION_KIND = 'member' as const;

const labelled = (label: string, transcriptHash: Uint8Array, fields: readonly string[]): Uint8Array =>
  concatBytes([
    utf8Bytes(label),
    new Uint8Array([0]),
    transcriptHash,
    ...fields.map(field => lengthPrefixed(utf8Bytes(field))),
  ]);

/** `"ferretry-member-join-v1" ‖ 0x00 ‖ TH ‖ LP(memberKey) ‖ LP(boxKey)`, each key as its base64url text. */
export function memberJoinMessage(transcriptHash: Uint8Array, memberKey: string, boxKey: string): Uint8Array {
  return labelled(MEMBER_JOIN_LABEL, transcriptHash, [memberKey, boxKey]);
}

/** `"ferretry-member-join-options-v1" ‖ 0x00 ‖ TH ‖ LP(memberKey) ‖ LP(origin)`, each as its text. */
export function memberJoinOptionsMessage(transcriptHash: Uint8Array, memberKey: string, origin: string): Uint8Array {
  return labelled(MEMBER_JOIN_OPTIONS_LABEL, transcriptHash, [memberKey, origin]);
}

/** `"ferretry-member-auth-v1" ‖ 0x00 ‖ TH ‖ LP("member") ‖ LP(keyId) ‖ LP(appSession)` */
export function memberAuthMessage(transcriptHash: Uint8Array, keyId: string, appSession: string): Uint8Array {
  return labelled(MEMBER_AUTH_LABEL, transcriptHash, [MEMBER_SESSION_KIND, keyId, appSession]);
}

/** `"ferretry-member-renew-v1" ‖ 0x00 ‖ TH ‖ LP(nonce as its base64url text)` */
export function memberRenewMessage(transcriptHash: Uint8Array, nonce: string): Uint8Array {
  return labelled(MEMBER_RENEW_LABEL, transcriptHash, [nonce]);
}

/** A member key on the wire: an Ed25519 SPKI, base64url — the same shape and checks as a device key. */
export const MemberKeySchema = DeviceKeySchema;
/** One Ed25519 signature by a member key. */
export const MemberProofSchema = DeviceProofSchema;

/**
 * The browser's X25519 BOX key, raw 32 bytes, base64url. Filed at join and used by phase 6 to wrap a
 * members-only artifact's content key to this browser. Only the all-zero key is refused here. The other
 * small-order points pass this check and are refused where they would matter: a wrap whose agreement yields
 * an all-zero shared secret aborts, as §6 aborts on an all-zero IKM (phase 6).
 */
export const MemberBoxKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/u, 'expected 32 bytes as base64url')
  .refine(text => {
    const bytes = fromBase64UrlFixed(text, X25519_PUBLIC_KEY_BYTES);
    return bytes !== null && !isAllZero(bytes);
  }, 'the all-zero X25519 key');

const Dialect = z.literal(SESSION_PROTOCOL_ID);

/**
 * `join`: redeem a share code once, registering a member key and proving this session holds it.
 *
 * Bounded only so a hostile record cannot be enormous. What a code, a client name or a key may BE is the
 * share API's to decide (`@ferretry/protocol`'s `registry-member.ts`), and a field that is merely malformed
 * must be refused exactly like a wrong code — the one generic `join-refused` — never as a parse failure a
 * guesser could tell apart. So this record is deliberately looser than those schemas.
 */
export const MemberJoinRecordSchema = z.strictObject({
  t: z.literal('join'),
  protocol: Dialect,
  code: z.string().min(1).max(64),
  clientName: z.string().min(1).max(256),
  memberKey: z.string().min(1).max(128),
  boxKey: z.string().min(1).max(128),
  proof: z.string().min(1).max(128),
  /**
   * The assertion of one of the person's passkeys, for a code that names a person who already has one. Optional so a
   * first join, and an older app, send the record they always did; a code that needs it and finds it missing is the
   * one generic refusal, with the code unspent.
   */
  passkey: z.unknown().optional(),
});
export type MemberJoinRecord = z.infer<typeof MemberJoinRecordSchema>;

/**
 * `join-options`: ask what joining with this code needs, without spending it. Like `join` it is deliberately
 * loose about what a code or a key may BE (a malformed field is the one generic refusal), and the key proves
 * this session holds it, so a stranger cannot make the daemon issue a challenge for a key it does not hold.
 * `origin` is the page's origin: the passkeys offered are the ones made there, and it is checked against the
 * origins this machine serves.
 */
export const MemberJoinOptionsRecordSchema = z.strictObject({
  t: z.literal('join-options'),
  protocol: Dialect,
  code: z.string().min(1).max(64),
  memberKey: z.string().min(1).max(128),
  origin: z.string().min(1).max(256),
  proof: z.string().min(1).max(128),
});
export type MemberJoinOptionsRecord = z.infer<typeof MemberJoinOptionsRecordSchema>;

/** `member`: open a request session on the member route table, proving the member key filed at join. */
export const MemberAuthRecordSchema = z.strictObject({
  t: z.literal('member'),
  protocol: Dialect,
  keyId: z.string().min(1).max(64),
  appSession: AppSessionSchema,
  proof: MemberProofSchema,
});
export type MemberAuthRecord = z.infer<typeof MemberAuthRecordSchema>;

/** The member's answer to a `renew`: the same key, over this session's transcript and the nonce. */
export const MemberRenewedRecordSchema = z.strictObject({
  t: z.literal('renewed'),
  protocol: Dialect,
  proof: MemberProofSchema,
});

/**
 * Every join outcome's plaintext is EXACTLY this many bytes, `joined` and `join-refused` alike, so the one
 * thing a relay operator could read off a join — the size of the sealed answer — says nothing about whether it
 * succeeded (docs/relay-protocol.md §14 "Member sessions"). It holds the largest `joined`: eight published
 * carriers of 2 KiB addresses, a 100-character publisher name and an 80-character label, with room to spare,
 * and fits one record.
 */
export const MEMBER_JOIN_OUTCOME_BYTES = 24 * 1024;

/**
 * A join outcome's content before it is padded: `t`, `protocol` and the fields the member mode decided. Its shape
 * beyond `t` is the member mode's contract (Registry); the session layer only pads and seals it.
 */
export interface JoinOutcomeContent {
  readonly t: 'joined' | 'join-refused' | 'join-challenge' | 'join-open';
  readonly protocol: typeof SESSION_PROTOCOL_ID;
  readonly [field: string]: unknown;
}

/**
 * The exact text of a join outcome, padded with ASCII spaces to {@link MEMBER_JOIN_OUTCOME_BYTES}, or `null` when
 * it cannot fit (a publisher that meets one sends the refusal instead, never an unpadded record). Pure: the same
 * outcome always writes the same text.
 */
export function padJoinOutcome(outcome: JoinOutcomeContent): string | null {
  let unpadded: number;
  try {
    unpadded = utf8Bytes(JSON.stringify({ ...outcome, pad: '' })).length;
  } catch {
    return null;
  }
  if (unpadded > MEMBER_JOIN_OUTCOME_BYTES) return null;
  return JSON.stringify({ ...outcome, pad: ' '.repeat(MEMBER_JOIN_OUTCOME_BYTES - unpadded) });
}
