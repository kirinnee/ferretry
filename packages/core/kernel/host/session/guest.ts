/** Keyless admission and refusal work for one public-registry session (§14). */
import type { CarrierPeer, HolderWatch, SessionMode, SessionPrincipal, ModeProof } from '../../contract/session.ts';
import type { SessionId } from '../../contract/ids.ts';
import { instant, transcriptKey } from './credentials.ts';
import { UNKNOWN_HOLDER_KEY } from './limits.ts';
import {
  deviceAuthMessage,
  toBase64Url,
  verifyDeviceProof,
  type ClientGuestRecord,
  type SessionCrypto,
} from './wire/index.ts';

interface GuestAdmission {
  readonly proof: ModeProof;
  readonly principal: SessionPrincipal;
  readonly release: () => void;
}

export async function admitGuest(input: {
  readonly claim: ClientGuestRecord;
  readonly mode: SessionMode | undefined;
  readonly transcript: Uint8Array;
  readonly crypto: SessionCrypto;
  readonly peer: CarrierPeer | undefined;
  readonly live: () => boolean;
  readonly revoked: () => void;
  readonly lapsed: () => void;
}): Promise<GuestAdmission | undefined> {
  const { claim, mode, transcript } = input;
  const proof: ModeProof = { mode: 'guest', body: { registryId: claim.registryId, appSession: claim.appSession } };
  const refuse = async (): Promise<undefined> => {
    // Match an unknown device's verification work. The peer supplied no proof or key.
    await verifyDeviceProof(
      input.crypto,
      UNKNOWN_HOLDER_KEY,
      toBase64Url(new Uint8Array(64)),
      deviceAuthMessage(transcript, 'auth', 'guest', claim.appSession),
    );
    return undefined;
  };
  let holder: SessionPrincipal['holder'] | undefined;
  try {
    if (mode?.principalKind === 'guest') holder = (await mode.admit?.(proof))?.holder;
  } catch {
    holder = undefined;
  }
  if (!input.live()) return undefined;
  if (holder === undefined || mode === undefined) return await refuse();
  const session = transcriptKey(transcript) as SessionId;
  const watch: HolderWatch = {
    session,
    appSession: claim.appSession,
    revoked: input.revoked,
    lapsed: input.lapsed,
    regranted: () => {},
  };
  let release: (() => void) | undefined;
  try {
    release = mode.watch?.(holder, watch);
  } catch {
    release = undefined;
  }
  if (!input.live()) {
    release?.();
    return undefined;
  }
  if (release === undefined) return await refuse();
  // The carrier is never told this link is proved: a guest stays an unproved link (evictable, counted against the
  // per-peer limit), so it can never crowd out a device or a member.
  return {
    proof,
    release,
    principal: { kind: 'guest', holder, session, leaseUntil: instant(0), appSession: claim.appSession },
  };
}
