import type { Log } from '../../contract/ports.ts';
import type { ModeProof, SessionMode } from '../../contract/session.ts';
import { SESSION_CLOSE_CODES, type SessionCloseCode } from './wire/constants.ts';

/**
 * WHAT THE DAEMON SAYS ABOUT A SESSION IT TURNED AWAY.
 *
 * The peer is told one uniform sentence; the daemon's own log keeps the reason, so an owner can say WHICH door was
 * shut. A line names the carrier and the id the credential CLAIMED: an identifier, never a key, a proof or a token.
 */

/** One `warn` for a session refused before it was live. */
export function refused(log: Log | undefined, carrier: string, why: string, holder?: string): void {
  log?.warn(`a session was refused: ${why}`, {
    carrier,
    ...(holder === undefined ? {} : { holder: holder.slice(0, 80) }),
  });
}

/** What a holder proof's body says the caller claimed to be, when it says it as a string. Total. */
export function claimedHolder(proof: { readonly body?: unknown }): string | undefined {
  const body = proof.body as { readonly deviceId?: unknown; readonly linkId?: unknown } | undefined;
  const claimed = body?.deviceId ?? body?.linkId;
  return typeof claimed === 'string' ? claimed : undefined;
}

/** Which check said no to a holder proof: the sentence the log keeps. Pure and total. */
export function whyHolder(
  modeKey: 'device' | 'member' | 'link',
  found: {
    readonly mode: unknown;
    readonly kind: string | undefined;
    readonly holder: unknown;
    readonly transcript: unknown;
  },
): string {
  if (found.mode === undefined || found.kind === undefined || found.kind === 'none') {
    return `the ${modeKey} mode is off or answers for no holder`;
  }
  if (found.holder === undefined) {
    return `no ${modeKey} holder answers for this credential (unknown, revoked, or idle too long)`;
  }
  if (found.transcript === undefined) return `the ${modeKey} session had no handshake transcript to sign`;
  return `the ${modeKey} signature did not verify against the holder's key`;
}

/**
 * The code a holder refusal closes with: the one refusal, except that a link the daemon remembers revoking is told so
 * (§18), because only that may stop the ferrets on the other machine.
 */
export async function closeCode(
  modeKey: 'device' | 'member' | 'link',
  mode: SessionMode | undefined,
  holder: unknown,
  proof: ModeProof,
): Promise<SessionCloseCode> {
  if (modeKey !== 'link' || holder !== undefined || mode?.wasRevoked === undefined)
    return SESSION_CLOSE_CODES.authRejected;
  const revoked = await mode.wasRevoked(proof).catch(() => false);
  return revoked ? SESSION_CLOSE_CODES.linkRevoked : SESSION_CLOSE_CODES.authRejected;
}

/** The code a live session is ended with when its holder is revoked: a link's says so (§18). */
export const revokedCode = (modeKey: 'device' | 'member' | 'link'): SessionCloseCode =>
  modeKey === 'link' ? SESSION_CLOSE_CODES.linkRevoked : SESSION_CLOSE_CODES.authRejected;

/** One `warn` for a renewal the holder's key did not sign. */
export function renewalUnsigned(log: Log | undefined, carrier: string, holder: string): void {
  refused(log, carrier, "a renewal was not signed by the holder's key", holder);
}

/** One `warn` for a session refused at open, before any credential was asked of it. */
export function atOpen(log: Log | undefined, carrier: string, code: number, reason: string): void {
  log?.warn(`a session was refused at open (${code}): ${reason}`, { carrier });
}
