/**
 * The owner's lists, as the wire shows them. Nothing here has a field for a code, a digest, a member key or a
 * box key: a view is built field by field from the stored record, never by spreading it.
 */
import { REGISTRY_SHARES_LISTED_MAX, type RegistryMemberView, type RegistryShareView } from '../boundary.ts';
import type { StoredMember, StoredShare } from './document.ts';
import { shareState } from './admission.ts';

export function memberView(member: StoredMember): RegistryMemberView {
  return {
    memberId: member.memberId,
    label: member.label,
    registryIds: [...member.registryIds],
    createdAt: member.createdAt,
    ...(member.viaShareId === undefined ? {} : { viaShareId: member.viaShareId }),
    keys: member.keys.map(key => ({
      keyId: key.keyId,
      clientName: key.clientName,
      joinedAt: key.joinedAt,
      ...(key.lastSeenAt === undefined ? {} : { lastSeenAt: key.lastSeenAt }),
      passkeys: key.passkeyCount,
      ...(key.passkeyWindowEndsAt === undefined ? {} : { passkeyWindowEndsAt: key.passkeyWindowEndsAt }),
    })),
  };
}

export function shareView(share: StoredShare, now: number): RegistryShareView {
  return {
    shareId: share.shareId,
    memberId: share.memberId,
    memberLabel: share.memberLabel,
    registryIds: [...share.registryIds],
    createdAt: share.createdAt,
    ...(share.expiresAt === undefined ? {} : { expiresAt: share.expiresAt }),
    uses: share.uses,
    state: shareState(share, now),
    ...(share.newPasskey === true ? { newPasskey: true } : {}),
    used: share.used,
    usedBy: share.usedBy.map(entry => ({ clientName: entry.clientName, keyId: entry.keyId, at: entry.at })),
  };
}

/** The live shares first, then the most recent of the rest, up to what a list answers. */
export function listedShares(shares: readonly StoredShare[], now: number): readonly RegistryShareView[] {
  const views = shares.map(share => shareView(share, now));
  const newestFirst = (left: RegistryShareView, right: RegistryShareView): number =>
    right.createdAt.localeCompare(left.createdAt);
  const live = views.filter(view => view.state === 'live').sort(newestFirst);
  const rest = views.filter(view => view.state !== 'live').sort(newestFirst);
  return [...live, ...rest].slice(0, REGISTRY_SHARES_LISTED_MAX);
}
