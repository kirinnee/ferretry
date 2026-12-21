/**
 * THE ADMISSION STEP: docs/relay-protocol.md §14 "The order of the checks", step 2, as one pure function
 * with no suspension point.
 *
 * It takes the stored documents and the reservations already waiting, and answers a reservation (with the
 * share as it stands once the code is spent) or ONE refusal. It changes nothing itself: the service that
 * calls it swaps the answer in synchronously, so two concurrent joins cannot both spend one code.
 *
 * ## The order, which is contract
 *
 * 1. Find the share by the code's SHA-256, compared in constant time against EVERY stored share and a dummy.
 * 2. It must be live: a code that is unknown, spent, expired or ended is one refusal.
 * 2b. A code for a person who already has a passkey needs that passkey PROVEN ({@link joinNeed}); without the proof the
 *    join is refused and THE CODE STAYS LIVE. The proof is verified before this step is asked and its outcome is
 *    handed in (`proven`): this function never sees an assertion.
 * 3. Room: the publisher's members and keys, the member's own keys, the member's registries. A refusal for
 *    room LEAVES THE CODE LIVE.
 * 4. The share's own hourly count of successful joins and redeems. Also leaves the code live.
 * 5. Burn the code (single use). A SHARING code (multi use) spends nothing here: it checks that a place is left under its cap,
 *    counting the joins already in flight, and adds one success to its hourly count. The exchange is counted when the join
 *    COMMITS ({@link exchanged}), so a join that is refused or fails never spends one.
 * 6. Reserve the key's slot.
 *
 * A REDEEM runs the same order for the code, then the Q5 rules (owner decision): a single-use code is burned
 * BEFORE it is compared with the redeeming browser's member, so a refusal still leaves it spent and the owner
 * is told; a sharing code spends nothing on a redeem, and a different member's browser is refused without counting.
 */
import {
  REGISTRY_MAX_KEYS_PER_MEMBER,
  REGISTRY_MAX_MEMBER_KEYS,
  REGISTRY_MAX_MEMBERS,
  REGISTRY_SHARE_MAX_REGISTRIES,
  REGISTRY_SHARE_HISTORY_MAX,
  REGISTRY_SHARE_USED_MAX,
  type RegistryShareRefusal,
  type RegistryShareState,
  MEMBER_JOINS_PER_HOUR,
} from '../boundary.ts';
import type { MembersDocument, SharesDocument, StoredMember, StoredShare } from './document.ts';

export const HOUR_MS = 60 * 60 * 1_000;

/** What compares two hex digests without leaking where they differ. */
export type DigestComparison = (left: string, right: string) => boolean;

/** A hash that no code has, compared against when there is nothing to find so that "none" costs what "some" does. */
const DUMMY_DIGEST = '0'.repeat(64);

/**
 * Why a step was refused, for the owner's log and the tests. The wire says one thing for several of these
 * (a joiner is told only `join-refused`); this is for the people who run the machine.
 */
type AdmissionReason =
  | 'unknown'
  | 'spent'
  | 'expired'
  | 'ended'
  | 'member-gone'
  | 'unknown-member'
  | 'members'
  | 'keys'
  | 'member-keys'
  | 'registries'
  | 'hourly'
  | 'other-member'
  | 'new-member'
  | 'proof-required'
  | 'approval-required';

/** A browser of one member used a code made for another (owner decision Q5): the owner is told. */
export interface CrossMemberUse {
  readonly shareId: string;
  /** The member whose browser used the code. */
  readonly memberId: string;
  /** The member the code was minted for. */
  readonly shareMemberId: string;
}

/**
 * How a join was let in. `first-browser`: the person had no passkey to prove (a new person, or one minted for before
 * they joined). `proof`: one of their passkeys was proved. `owner-approved`: the owner marked this invite "They need a
 * new passkey" (D8), so the new browser registers its own.
 */
type JoinEntry = 'first-browser' | 'proof' | 'owner-approved';

export interface JoinReservation {
  readonly kind: 'join';
  readonly reservationId: string;
  readonly shareId: string;
  readonly memberId: string;
  readonly memberLabel: string;
  readonly registryIds: readonly string[];
  /** How the join was let in, for the audit. */
  readonly entry: JoinEntry;
  /** True for an exchange of a sharing code: its label is the CODE's name, not a person's, and it reserves nothing. */
  readonly sharing?: true;
}

export interface RedeemReservation {
  readonly kind: 'redeem';
  readonly reservationId: string;
  readonly shareId: string;
  readonly memberId: string;
  /** The registries the redeem adds, in the share's order. Empty when the member already held them all. */
  readonly added: readonly string[];
}

export type Reservation = JoinReservation | RedeemReservation;

export interface Refused {
  readonly ok: false;
  readonly refusal: RegistryShareRefusal;
  readonly reason: AdmissionReason;
  /** The shares as they stand: unchanged, except that a single-use code a redeem was refused for is spent. */
  readonly shares: SharesDocument;
  /** Whether the code can still be used. A refusal for room or the hourly count leaves it live. */
  readonly leftLive: boolean;
  readonly crossMember?: CrossMemberUse;
}

export interface Admitted<R extends Reservation> {
  readonly ok: true;
  readonly shares: SharesDocument;
  readonly reservation: R;
}

export type JoinAdmission = Admitted<JoinReservation> | Refused;
export type RedeemAdmission = Admitted<RedeemReservation> | Refused;

/** What one admission reads. */
export interface Probe {
  readonly members: MembersDocument;
  readonly shares: SharesDocument;
  /** Joins that passed this step and have not committed or been released yet: they hold slots. */
  readonly pending: readonly JoinReservation[];
  readonly now: number;
  /** The SHA-256 of the code the caller presented, lowercase hex. */
  readonly digest: string;
  readonly compare: DigestComparison;
  readonly reservationId: string;
  /** The share and person a passkey proof was just verified for, when one was. */
  readonly proven?: { readonly shareId: string; readonly memberId: string };
}

/** A share's state at `now`: a stored `live` whose time has passed reads as `expired`. */
export function shareState(share: StoredShare, now: number): RegistryShareState {
  if (share.state !== 'live') return share.state;
  return share.expiresAt !== undefined && Date.parse(share.expiresAt) <= now ? 'expired' : 'live';
}

/**
 * The share whose digest this is, looking at EVERY stored share and the dummy whatever is found, so a
 * publisher with no live share takes the same path as one with many.
 */
export function locateShare(
  shares: SharesDocument,
  digest: string,
  compare: DigestComparison,
): StoredShare | undefined {
  let found: StoredShare | undefined;
  for (const share of shares.shares) if (compare(share.codeSha256, digest)) found = share;
  compare(DUMMY_DIGEST, digest);
  return found;
}

const refused = (
  probe: Probe,
  refusal: RegistryShareRefusal,
  reason: AdmissionReason,
  extra: Partial<Pick<Refused, 'shares' | 'crossMember'>> = {},
): Refused => ({
  ok: false,
  refusal,
  reason,
  shares: extra.shares ?? probe.shares,
  leftLive: extra.shares === undefined,
  ...(extra.crossMember === undefined ? {} : { crossMember: extra.crossMember }),
});

/** What a join with this share needs: nothing, a proof of the person's passkey, or the owner's say-so first. */
export type JoinNeed = 'first-browser' | 'owner-approved' | 'proof' | 'blocked';

/**
 * What a join through this share needs (docs/registry.md § Joining as someone who is already here). Pure.
 *
 * - No such person yet: nothing; this is their first browser.
 * - The owner marked the invite (D8): nothing; the new browser registers its own passkey.
 * - A SHARING code (multi-use): nothing. Every exchange makes a new person of its own, so there is nobody to prove.
 * - The person has a passkey: a proof of one of them.
 * - The person has no passkey and the code was minted for them while they existed: BLOCKED until the owner marks the
 *   invite. Nothing is ever approved by the machine; a forwarded invite for a person with no passkey left is refused
 *   rather than opened.
 * - The person has no passkey and the code was minted before they joined: nothing, but only while a browser of theirs
 *   is still inside its passkey window (the owner made two invites for a new person and the second arrives within the
 *   first browser's window). Once no window is open, the person is as good as one who existed, so it is BLOCKED and the
 *   owner marks the invite.
 */
export function joinNeed(share: StoredShare, member: StoredMember | undefined, now: number): JoinNeed {
  if (share.uses.kind === 'multi' || member === undefined) return 'first-browser';
  if (share.newPasskey === true) return 'owner-approved';
  if (member.keys.some(key => key.passkeyCount > 0)) return 'proof';
  const inWindow = member.keys.some(
    key => key.passkeyWindowEndsAt !== undefined && Date.parse(key.passkeyWindowEndsAt) > now,
  );
  return share.memberKind === 'new' && inWindow ? 'first-browser' : 'blocked';
}

/** The share, or the refusal for a code that is not live. */
function liveShare(probe: Probe): StoredShare | Refused {
  const share = locateShare(probe.shares, probe.digest, probe.compare);
  if (share === undefined) return { ...refused(probe, 'share_refused', 'unknown'), leftLive: false };
  const state = shareState(share, probe.now);
  return state === 'live' ? share : { ...refused(probe, 'share_refused', state), leftLive: false };
}

const recentSuccesses = (share: StoredShare, now: number): readonly number[] =>
  share.successes.filter(at => at > now - HOUR_MS);

const mergedRegistry = (member: StoredMember | undefined, extra: readonly string[]): number =>
  new Set([...(member?.registryIds ?? []), ...extra]).size;

/** The room a join needs, or the first thing it would overrun. */
function roomProblem(
  probe: Probe,
  share: StoredShare,
  member: StoredMember | undefined,
  memberId: string,
): AdmissionReason | undefined {
  const stored = new Set(probe.members.members.map(entry => entry.memberId));
  const members = new Set(probe.pending.map(entry => entry.memberId).filter(id => !stored.has(id)));
  if (member === undefined) members.add(memberId);
  if (stored.size + members.size > REGISTRY_MAX_MEMBERS) return 'members';
  const keys = probe.members.members.reduce((sum, entry) => sum + entry.keys.length, 0) + probe.pending.length + 1;
  if (keys > REGISTRY_MAX_MEMBER_KEYS) return 'keys';
  const ownKeys = (member?.keys.length ?? 0) + probe.pending.filter(entry => entry.memberId === memberId).length + 1;
  if (ownKeys > REGISTRY_MAX_KEYS_PER_MEMBER) return 'member-keys';
  if (mergedRegistry(member, share.registryIds) > REGISTRY_SHARE_MAX_REGISTRIES) return 'registries';
  return undefined;
}

const instant = (ms: number): string => new Date(ms).toISOString();

/** The share with one more success on its hourly count; a sharing code spends nothing here (see {@link exchanged}). */
const counted = (share: StoredShare, now: number): StoredShare => ({
  ...share,
  successes: [...recentSuccesses(share, now), now].slice(-MEMBER_JOINS_PER_HOUR),
});

/** The single-use share burned at admission (the contract's step 5): spent, and when it stopped. */
function burned(share: StoredShare, now: number, succeeded: boolean): StoredShare {
  const spent = succeeded ? counted(share, now) : share;
  return { ...spent, used: share.used + 1, state: 'spent', endedAt: instant(now) };
}

/**
 * The sharing code with one exchange COUNTED, called when its join commits and not before: a join that is refused or
 * fails spends nothing. The count stops at the largest number the file holds and the history keeps only the latest few,
 * so a code with no cap that thousands of people exchange can never write a document the schema refuses. The code is spent
 * when the cap is reached, and says when.
 */
export function exchanged(share: StoredShare, use: StoredShare['usedBy'][number], now: number): StoredShare {
  const used = Math.min(share.used + 1, REGISTRY_SHARE_USED_MAX);
  const done = share.uses.kind === 'multi' && share.uses.cap !== undefined && used >= share.uses.cap;
  return {
    ...share,
    used,
    usedBy: [...share.usedBy, use].slice(-REGISTRY_SHARE_HISTORY_MAX),
    ...(done ? { state: 'spent' as const, endedAt: instant(now) } : {}),
  };
}

const withShare = (shares: SharesDocument, next: StoredShare): SharesDocument => ({
  ...shares,
  shares: shares.shares.map(share => (share.shareId === next.shareId ? next : share)),
});

/** Step 2 of a join: find, live, room, the hourly count, spend the code, reserve the key's slot. */
export function admitJoin(probe: Probe): JoinAdmission {
  const share = liveShare(probe);
  if ('ok' in share) return share;
  // A sharing code counts an exchange when its join COMMITS, so the joins already in flight hold their places: the cap is never
  // passed, and a join that fails gives its place back. The code stays live, because the places may free up.
  if (
    share.uses.kind === 'multi' &&
    share.uses.cap !== undefined &&
    share.used + probe.pending.filter(held => held.shareId === share.shareId).length >= share.uses.cap
  )
    return refused(probe, 'share_refused', 'spent');
  const member = probe.members.members.find(entry => entry.memberId === share.memberId);
  // A code made for a member who has since gone cannot make a browser of them: it is refused and left alone,
  // because ending the member ended their shares and this one only survives a failed write.
  if (member === undefined && share.memberKind === 'existing') return refused(probe, 'share_refused', 'member-gone');
  const need = joinNeed(share, member, probe.now);
  // A sharing code makes a NEW person of its own for every exchange: the member id is made here, from the reservation's
  // random id, so two joins in flight can never land on one member.
  const memberId = share.uses.kind === 'multi' ? `mbr_${probe.reservationId}` : share.memberId;
  if (need === 'blocked') return refused(probe, 'share_refused', 'approval-required');
  if (need === 'proof' && (probe.proven?.shareId !== share.shareId || probe.proven.memberId !== share.memberId))
    return refused(probe, 'share_refused', 'proof-required');
  const room = roomProblem(probe, share, member, memberId);
  if (room !== undefined) return refused(probe, 'members_full', room);
  if (recentSuccesses(share, probe.now).length >= MEMBER_JOINS_PER_HOUR)
    return refused(probe, 'members_full', 'hourly');
  return {
    ok: true,
    shares: withShare(
      probe.shares,
      share.uses.kind === 'multi' ? counted(share, probe.now) : burned(share, probe.now, true),
    ),
    reservation: {
      kind: 'join',
      reservationId: probe.reservationId,
      shareId: share.shareId,
      memberId,
      memberLabel: member?.label ?? share.memberLabel,
      registryIds: share.registryIds,
      entry: need === 'proof' ? 'proof' : need === 'owner-approved' ? 'owner-approved' : 'first-browser',
      ...(share.uses.kind === 'multi' ? { sharing: true as const } : {}),
    },
  };
}

/** Step 2 of a redeem by a browser that already belongs to `memberId` (owner decision Q5). */
export function admitRedeem(probe: Probe, memberId: string): RedeemAdmission {
  const share = liveShare(probe);
  if ('ok' in share) return share;
  const member = probe.members.members.find(entry => entry.memberId === memberId);
  if (member === undefined) return refused(probe, 'member_unknown', 'unknown-member');
  const mismatch = share.memberId !== memberId;
  const mismatchRefusal = share.memberKind === 'new' ? 'share_new_member' : 'share_other_member';
  const mismatchReason = share.memberKind === 'new' ? 'new-member' : 'other-member';
  const added = share.registryIds.filter(id => !member.registryIds.includes(id));
  const reservation: RedeemReservation = {
    kind: 'redeem',
    reservationId: probe.reservationId,
    shareId: share.shareId,
    memberId,
    added,
  };

  if (share.uses.kind === 'multi') {
    // SHARING MODE: a browser that already belongs here is RECOGNISED, not counted: an identity this very code made, or one
    // that already holds everything the code gives. It is given nothing (the owner may have taken a registry from it on
    // purpose) and spends nothing. Any other member lacking what the code gives is refused without counting, and nobody is
    // told: the code is for new people, and an existing person's access is never widened by a code for strangers.
    const recognised = member.viaShareId === share.shareId || added.length === 0;
    if (!recognised) return { ...refused(probe, 'share_other_member', 'other-member'), leftLive: true };
    return { ok: true, shares: probe.shares, reservation: { ...reservation, added: [] } };
  }
  if (!mismatch && mergedRegistry(member, share.registryIds) > REGISTRY_SHARE_MAX_REGISTRIES)
    return refused(probe, 'members_full', 'registries');
  if (recentSuccesses(share, probe.now).length >= MEMBER_JOINS_PER_HOUR)
    return refused(probe, 'members_full', 'hourly');

  if (mismatch) {
    // Single use: BURN FIRST, then compare. Whatever the answer, nobody else can use this code.
    return refused(probe, mismatchRefusal, mismatchReason, {
      shares: withShare(probe.shares, burned(share, probe.now, false)),
      crossMember: { shareId: share.shareId, memberId, shareMemberId: share.memberId },
    });
  }
  return { ok: true, shares: withShare(probe.shares, burned(share, probe.now, true)), reservation };
}
