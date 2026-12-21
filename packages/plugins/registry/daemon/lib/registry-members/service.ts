/**
 * The people this machine shares registries with, and the codes that let them in (docs/registry.md § Members).
 *
 * ## Why the state lives in memory
 *
 * The admission step is ONE synchronous step (docs/relay-protocol.md §14): two concurrent joins cannot both
 * spend one code because nothing can run between the lookup and the spend. That needs the documents in
 * memory. They are loaded once, on first use, and every change is applied to memory FIRST and written
 * second; a write that fails puts back what it changed unless something else changed it meanwhile.
 *
 * A burned code is the exception: it stays burned in memory when a persist fails (contract step 3), so the
 * owner sees a share used with no key behind it and mints another.
 *
 * ## Reservations
 *
 * A join that passed the admission step holds a slot until it is committed or released. Whoever admits MUST
 * commit or {@link release} in a try/finally, and MUST await `persisted` on the answer before replying: the
 * burn of a code is on disk before the joiner hears anything. A reservation also lapses on its own after
 * 30 seconds, judged at the moment commit was ASKED, not when its turn in the queue comes. Every change that takes access away (a revoke, a registry taken or deleted, a share ended)
 * VOIDS the reservations it touches in the same queue, and a commit refuses a reservation that is no longer
 * held, so nothing the owner removed comes back through a join that was already in flight.
 *
 * ## A name is an ID
 *
 * Two members never share a name (compared by `memberNameKey`). A name is held by a member, or RESERVED by a
 * live share that names a person who has not joined yet (or by a join in flight), and a reservation lapses by
 * itself: it is read from the shares, so an ended, expired or used-up share no longer holds it and a person
 * removed before anyone joined frees the name again.
 *
 * ## The order of a revoke
 *
 * `members.json` is written FIRST, then `shares.json`, then live sessions are closed (`LiveMemberSessions`): what the person can reach must stop before anything else is tidied.
 */
import {
  REGISTRY_MAX_LIVE_SHARES,
  REGISTRY_SHARE_EXPIRY_SECONDS,
  REGISTRY_SHARE_MAX_REGISTRIES,
  REGISTRY_SHARES_LISTED_MAX,
  RegistryShareCodeSchema,
  type RegistryMemberList,
  type RegistryMemberView,
  REGISTRY_SHARE_HISTORY_MAX,
  type RegistryShareIdentitiesRemoved,
  type RegistryShareList,
  type RegistryShareMintRequest,
  type RegistryShareMintResponse,
  type RegistryShareView,
  MEMBER_PASSKEY_WINDOW_SECONDS,
  memberNameKey,
  shareLinkUrl,
} from '../boundary.ts';
import { DaemonIdSchema } from '../boundary.ts';
import type { RelayCrypto } from '../relay-wire/index.ts';
import { secretsMatch } from '../secrets-match.ts';
import {
  admitJoin,
  admitRedeem,
  exchanged,
  type Admitted,
  joinNeed,
  type JoinNeed,
  locateShare,
  type CrossMemberUse,
  type DigestComparison,
  type JoinAdmission,
  type JoinReservation,
  type Probe,
  type RedeemAdmission,
  type RedeemReservation,
  type Refused,
  type Reservation,
  shareState,
} from './admission.ts';
import {
  EMPTY_SHARES_DOCUMENT,
  type MembersDocument,
  type SharesDocument,
  type StoredMember,
  type StoredMemberKey,
  type StoredShare,
} from './document.ts';
import { exchangeName, freeMemberName, type MemberRename } from './names.ts';
import type {
  RegistryDirectory,
  RegistryMembersStore,
  RegistrySharesStore,
  MemberAuditSink,
  MemberSessionCloser,
  ShareCodeHasher,
  ShareLinkSource,
} from './ports.ts';
import { pruneShares } from './prune.ts';
import { RegistryMemberRefusal } from './refusal.ts';
import { keyExpired, sweepMembers, type RemovedKey } from './sweep.ts';
import { listedShares, memberView, shareView } from './views.ts';
import { LiveWindowLedger, type LiveWindowView } from '@ferretry/std/live-window';

export interface RegistryMemberDeps {
  readonly members: RegistryMembersStore;
  readonly shares: RegistrySharesStore;
  readonly hasher: ShareCodeHasher;
  readonly crypto: Pick<RelayCrypto, 'randomBytes'>;
  readonly registries: RegistryDirectory;
  readonly links: ShareLinkSource;
  readonly sessions: MemberSessionCloser;
  readonly audit: MemberAuditSink;
  /** Told once, when people were renamed so that every name is unique: the owner reads it at boot. */
  readonly onRenamed?: (renames: readonly MemberRename[]) => void;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** Compares two digests. Defaults to the constant-time compare; a test passes its own to watch the path. */
  readonly compare?: DigestComparison;
}

/** What a browser hands the publisher at a join. The ids and the window are this service's to make. */
export interface NewMemberKey {
  readonly memberKey: string;
  readonly boxKey: string;
  readonly clientName: string;
}

/** What a join leaves behind, for the `joined` answer. */
export interface JoinedMember {
  readonly memberId: string;
  readonly keyId: string;
  readonly label: string;
  readonly registryCount: number;
  readonly passkeyWindowEndsAt: string;
}

/** The share and person a passkey proof was just verified for. */
export interface JoinProven {
  readonly shareId: string;
  readonly memberId: string;
}

/** What a join with a code needs, and whose invite it is. */
export interface JoinNeeded {
  readonly need: JoinNeed;
  readonly shareId: string;
  readonly memberId: string;
  readonly memberLabel: string;
}

/** Who spent a redeem, so the share can list it. A redeem that adds nothing records nobody. */
export interface RedeemedBy {
  readonly keyId: string;
  readonly clientName: string;
}

export interface RevokedMember {
  readonly memberId: string;
  readonly keysRemoved: number;
  readonly sharesEnded: number;
}

export interface RemovedMemberKey {
  readonly memberId: string;
  readonly keyId: string;
}

export interface RemovedMemberRegistry {
  readonly memberId: string;
  readonly registryId: string;
}

/** A browser as a member session reads it: the key to verify, and the grants to check on every request. */
export interface MemberAccess {
  readonly memberId: string;
  readonly keyId: string;
  readonly label: string;
  readonly memberKey: string;
  readonly clientName: string;
  readonly registryIds: readonly string[];
  readonly passkeyCount: number;
  readonly passkeyWindowEndsAt?: string;
}

/** How stale `lastSeenAt` may be before a session writes it again: the idle expiry counts in days. */
const LAST_SEEN_GRANULARITY_MS = 10 * 60 * 1_000;

/** The most passkeys one browser files; the document's own bound. */
const MEMBER_PASSKEYS_MAX = 16;

interface State {
  readonly members: MembersDocument;
  readonly shares: SharesDocument;
}

/** How long a reservation holds its slot before it lapses. */
const RESERVATION_TTL_MS = 30_000;

/** An admission answer plus the write that makes its change durable. A refusal that burned a code has one too. */
export type Durable<T> = T & { readonly persisted: Promise<void> };

interface Held {
  readonly reservation: Reservation;
  readonly expiresAt: number;
}

const reservedRegistry = (reservation: Reservation): readonly string[] =>
  reservation.kind === 'join' ? reservation.registryIds : reservation.added;

const instant = (ms: number): string => new Date(ms).toISOString();

function randomText(crypto: Pick<RelayCrypto, 'randomBytes'>): string {
  return btoa(String.fromCharCode(...crypto.randomBytes(16)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

export class RegistryMemberService {
  #queue: Promise<unknown> = Promise.resolve();
  #state: State | undefined;
  #loading: Promise<void> | undefined;
  readonly #held = new Map<string, Held>();
  /**
   * WHEN A SHARE INVITE WAS LIVE (see {@link RegistryMemberService.window}): every share is opened here the moment it is live
   * in the document and closed only once the write that ended it has COMMITTED (a pending or failed write can put the share
   * back to joinable, so it stays open through it), whichever way it ended. An invite's link is a credential for exactly
   * that long, and nothing a page can write says otherwise.
   */
  readonly #window: LiveWindowLedger;
  /** The shares {@link RegistryMemberService.#open} opened and no committed write has shown to be over yet. */
  readonly #windowOpen = new Set<string>();
  readonly #unfinishedRemovals = new Set<string>();
  /**
   * People whose removal was asked for and has NOT reached the disk, though their record is back in memory so the owner still sees
   * them and can retry. They are denied for as long as they are here: a failed write never gives access back. Set BEFORE the record
   * is put back, so it also covers the sessions being closed; cleared only by the removal finishing.
   */
  readonly #removalPending = new Set<string>();
  /** A person whose removal was part of "remove all" for one code and has not reached the disk: asking again finishes it. */
  readonly #unfinishedOf = new Map<string, string>();
  readonly #compare: DigestComparison;

  constructor(private readonly deps: RegistryMemberDeps) {
    this.#compare = deps.compare ?? secretsMatch;
    this.#window = new LiveWindowLedger(deps.now);
  }

  // ── Loading ────────────────────────────────────────────────────────────────────────────────────

  /**
   * Reads both documents once. A damaged file is an error here, never an empty list. Whoever admits a join
   * awaits this in step 1, because the admission step itself cannot wait.
   */
  async ready(): Promise<void> {
    if (this.#state !== undefined && this.#loading === undefined) return;
    this.#loading ??= this.#load().finally(() => {
      this.#loading = undefined;
    });
    await this.#loading;
  }

  async #load(): Promise<void> {
    const [members, shares] = await Promise.all([this.deps.members.read(), this.deps.shares.read()]);
    this.#state ??= { members, shares };
    // An invite still live on disk may have its link open in a page since before this process began.
    this.#open(this.#state.shares);
  }

  /**
   * WHAT AN AGENT'S BROWSER MAY ASK: whether a share invite is live, as yes or no, never which one. Until the shares have
   * been read the answer is "yes" for every question (an unread document is not an empty one) and reading starts at once.
   */
  get window(): LiveWindowView {
    const known = (): boolean => this.#state !== undefined;
    const settle = (): void => {
      if (!known()) void this.ready().catch(() => undefined);
    };
    return {
      live: () => {
        settle();
        return !known() || this.#window.live();
      },
      liveSince: sinceMs => {
        settle();
        return !known() || this.#window.liveSince(sinceMs);
      },
    };
  }

  /**
   * Opens the ledger for every live share of `shares`, from the document alone. It NEVER closes: closing is only for what
   * is durably gone ({@link RegistryMemberService.#closeEnded}), because a write that has not committed can still roll the
   * share back to joinable, and a link that was on a page then still has to be known about.
   */
  #open(shares: SharesDocument): void {
    const now = this.deps.now();
    for (const share of shares.shares) {
      if (shareState(share, now) !== 'live') continue;
      const deadline = share.expiresAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(share.expiresAt);
      this.#window.open(share.shareId, Number.isFinite(deadline) ? deadline : Number.POSITIVE_INFINITY);
      this.#windowOpen.add(share.shareId);
    }
  }

  /**
   * THE ONE PLACE A SHARE'S INTERVAL IS CLOSED: a document that has been WRITTEN says each share still open here is over (spent,
   * ended, expired) or is gone altogether (forgotten 30 days on). Every write of the shares ends here, whichever act made it,
   * so a code with no time limit can never leave the agent browser shut out for as long as the daemon runs.
   */
  #wrote(committed: SharesDocument): void {
    const now = this.deps.now();
    for (const id of this.#windowOpen) {
      const share = committed.shares.find(entry => entry.shareId === id);
      if (share !== undefined && shareState(share, now) === 'live') continue;
      this.#window.close(id);
      this.#windowOpen.delete(id);
    }
  }

  async #renamed(rename: MemberRename): Promise<void> {
    await this.deps.audit
      .record({
        event: 'registry.member.renamed',
        actor: { kind: 'host' },
        cause: 'daemon',
        subject: rename.memberId,
        outcome: 'succeeded',
        detail: { memberId: rename.memberId, reason: 'duplicate-name' },
      })
      .catch(() => undefined);
  }

  // ── The admission step (2b-2 calls these) ───────────────────────────────────────────────────────

  /**
   * Step 2 of a join, synchronously: find the code, check it is live, check room and the hourly count, spend
   * it, reserve a key slot. Answers a reservation or ONE refusal. {@link ready} must have resolved.
   */
  admitJoin(codeText: string, now: number, proven?: JoinProven): Durable<JoinAdmission> {
    return this.#admit(codeText, now, probe => admitJoin({ ...probe, ...(proven === undefined ? {} : { proven }) }));
  }

  /**
   * What a join with this code needs, WITHOUT spending anything: nothing, a proof of the person's passkey, or the
   * owner's say-so first. `undefined` for a code that is unknown, not live or for a person who has gone; the caller
   * refuses those exactly as it refuses everything. Synchronous, like the admission step. {@link ready} must have resolved.
   */
  joinNeed(codeText: string, now: number): JoinNeeded | undefined {
    const state = this.#state;
    if (state === undefined) return undefined;
    const share = locateShare(state.shares, this.deps.hasher.hex(codeText), this.#compare);
    if (share === undefined || shareState(share, now) !== 'live') return undefined;
    const member = state.members.members.find(entry => entry.memberId === share.memberId);
    if (member === undefined && share.memberKind === 'existing') return undefined;
    return {
      need: joinNeed(share, member, now),
      shareId: share.shareId,
      memberId: share.memberId,
      memberLabel: member?.label ?? share.memberLabel,
    };
  }

  /** Step 2 of a redeem by a browser that already belongs to `memberId`. */
  admitRedeem(codeText: string, memberId: string, now: number): Durable<RedeemAdmission> {
    return this.#admit(codeText, now, probe => admitRedeem(probe, memberId));
  }

  #admit<R extends Reservation>(
    codeText: string,
    now: number,
    run: (probe: Probe) => Admitted<R> | Refused,
  ): Durable<Admitted<R> | Refused> {
    const state = this.#state;
    // Not loaded is a refusal, not a guess: the caller forgot to await `ready`, and nothing is spent.
    if (state === undefined)
      return {
        ok: false,
        refusal: 'share_refused',
        reason: 'unknown',
        shares: EMPTY_SHARES_DOCUMENT,
        leftLive: false,
        persisted: Promise.resolve(),
      };
    for (const [id, held] of this.#held) if (held.expiresAt <= now) this.#held.delete(id);
    const decision = run({
      members: state.members,
      shares: state.shares,
      pending: [...this.#held.values()].flatMap(held => (held.reservation.kind === 'join' ? [held.reservation] : [])),
      now,
      digest: this.deps.hasher.hex(codeText),
      compare: this.#compare,
      reservationId: randomText(this.deps.crypto),
    });
    const shares = pruneShares(decision.shares, now);
    this.#state = { ...state, shares };
    if (decision.ok)
      this.#held.set(decision.reservation.reservationId, {
        reservation: decision.reservation,
        expiresAt: now + RESERVATION_TTL_MS,
      });
    else if (decision.crossMember !== undefined) this.#tell(decision.crossMember);
    // Every change to a share (a burn, a counted use, a refusal that spent the code) is on disk before the answer.
    return { ...decision, shares, persisted: shares === state.shares ? Promise.resolve() : this.#persistShares() };
  }

  /** Resolves when every write queued so far, the burns an admission made included, has finished. */
  async flushed(): Promise<void> {
    await this.#serially(async () => undefined);
  }

  #persistShares(): Promise<void> {
    const written = this.#serially(async () => {
      const document = this.#loaded().shares;
      await this.deps.shares.write(document);
      this.#wrote(document);
    });
    written.catch(() => undefined);
    return written;
  }

  /** The reservation, taken out of the held ones; a reservation that was voided or has lapsed is refused. */
  #claim(reservation: Reservation, now: number): void {
    const held = this.#held.get(reservation.reservationId);
    this.#held.delete(reservation.reservationId);
    if (held === undefined || held.expiresAt <= now)
      throw new RegistryMemberRefusal('share_refused', 'that join is no longer open');
  }

  #void(which: (reservation: Reservation) => boolean): void {
    for (const [id, held] of this.#held) if (which(held.reservation)) this.#held.delete(id);
  }

  /**
   * Step 3 of a join: persist the member and the key. The shares are written first, so the spent code is on
   * disk before the key is. A write that fails throws and puts the member side back; the code STAYS SPENT
   * (the admission already burned it) and the caller {@link release}s the slot.
   */
  async commit(reservation: JoinReservation, key: NewMemberKey): Promise<JoinedMember> {
    // The lapse is judged at the moment of the ask: a slow disk ahead in the queue must not refuse a real join.
    const requestedAt = this.deps.now();
    return await this.#serially(async () => {
      const known = await this.deps.registries.knownIds();
      const state = this.#loaded();
      const now = this.deps.now();
      this.#claim(reservation, requestedAt);
      const share = state.shares.shares.find(entry => entry.shareId === reservation.shareId);
      const existing = state.members.members.find(member => member.memberId === reservation.memberId);
      // What the owner took away while the join was in flight does not come back: the member must still be
      // there when the share names one, and only registries the share still gives and that still exist are filed.
      const memberGone = share?.memberKind === 'existing' && existing === undefined;
      const given = memberGone ? [] : (share?.registryIds ?? []);
      const registryIds = given.filter(id => reservation.registryIds.includes(id) && known.has(id));
      if (registryIds.length === 0)
        throw new RegistryMemberRefusal('share_refused', 'that share no longer gives anything');
      if (state.members.members.some(member => member.keys.some(other => other.memberKey === key.memberKey)))
        throw new RegistryMemberRefusal('share_refused', 'that browser key is already registered here');
      const keyId = `mk_${randomText(this.deps.crypto)}`;
      const windowEnds = instant(now + MEMBER_PASSKEY_WINDOW_SECONDS * 1_000);
      const stored: StoredMemberKey = {
        keyId,
        memberKey: key.memberKey,
        boxKey: key.boxKey,
        clientName: key.clientName,
        joinedAt: instant(now),
        passkeyCount: 0,
        passkeyWindowEndsAt: windowEnds,
      };
      // A named invitation's name is free by construction: it was reserved at mint. Only a share minted before names were IDs can
      // find it taken now, and that person is then given a free name rather than a second copy of someone's ID.
      const sharing = share?.uses.kind === 'multi';
      // A sharing code names the CODE: this exchange's person is "‹code› 3", the next free number, and the owner may rename them.
      // The number is the whole count, not how much history is kept. A name another invitation has RESERVED is never taken: a
      // stranger's identity must not stand where the person the owner named is about to be.
      const wanted = sharing ? exchangeName(reservation.memberLabel, (share?.used ?? 0) + 1) : reservation.memberLabel;
      const taken = new Set([...this.#nameKeys(state.members), ...this.#reservedKeys(now, reservation.memberId)]);
      const label = existing === undefined ? freeMemberName(wanted, taken) : reservation.memberLabel;
      const member: StoredMember =
        existing === undefined
          ? {
              memberId: reservation.memberId,
              label,
              registryIds,
              createdAt: instant(now),
              ...(sharing ? { viaShareId: reservation.shareId } : {}),
              keys: [stored],
            }
          : {
              ...existing,
              registryIds: [...new Set([...existing.registryIds, ...registryIds])],
              keys: [...existing.keys, stored],
            };
      const members: MembersDocument = {
        ...state.members,
        members:
          existing === undefined
            ? [...state.members.members, member]
            : this.#membersWith(state.members, member).members,
      };
      // A sharing code counts this exchange HERE, now that nothing can refuse the join any more (a refusal above spends nothing).
      const shares = this.#usedBy(
        state.shares,
        reservation.shareId,
        { clientName: key.clientName, keyId, at: instant(now) },
        now,
      );
      this.#state = { members, shares };
      let sharesWritten = false;
      try {
        await this.deps.shares.write(shares);
        sharesWritten = true;
        this.#wrote(shares);
        await this.deps.members.write(members);
      } catch (error) {
        // The spend is on disk once the shares are: it stays spent in memory too (burn first), and only the member goes back.
        this.#revert(members, sharesWritten ? undefined : shares, state);
        throw error;
      }
      if (existing === undefined && !sharing && label !== reservation.memberLabel) {
        const rename = { memberId: member.memberId, from: reservation.memberLabel, to: label };
        await this.#renamed(rename);
        this.deps.onRenamed?.([rename]);
      }
      return {
        memberId: member.memberId,
        keyId,
        label: member.label,
        registryCount: member.registryIds.length,
        passkeyWindowEndsAt: windowEnds,
      };
    });
  }

  /** Step 3 of a redeem: the registries it adds are filed. A redeem that adds nothing writes nothing. */
  async commitRedeem(reservation: RedeemReservation, by: RedeemedBy): Promise<void> {
    const requestedAt = this.deps.now();
    await this.#serially(async () => {
      const known = await this.deps.registries.knownIds();
      const state = this.#loaded();
      this.#claim(reservation, requestedAt);
      const member = state.members.members.find(entry => entry.memberId === reservation.memberId);
      if (member === undefined) throw new RegistryMemberRefusal('member_unknown', 'that member no longer exists');
      if (reservation.added.length === 0) return;
      const share = state.shares.shares.find(entry => entry.shareId === reservation.shareId);
      const added = (share?.registryIds ?? []).filter(
        id => reservation.added.includes(id) && known.has(id) && !member.registryIds.includes(id),
      );
      if (added.length === 0) throw new RegistryMemberRefusal('share_refused', 'that share no longer gives anything');
      const members = this.#membersWith(state.members, {
        ...member,
        registryIds: [...new Set([...member.registryIds, ...added])],
      });
      const shares = this.#usedBy(
        state.shares,
        reservation.shareId,
        { clientName: by.clientName, keyId: by.keyId, at: instant(this.deps.now()) },
        this.deps.now(),
      );
      this.#state = { members, shares };
      let sharesWritten = false;
      try {
        await this.deps.shares.write(shares);
        sharesWritten = true;
        this.#wrote(shares);
        await this.deps.members.write(members);
      } catch (error) {
        this.#revert(members, sharesWritten ? undefined : shares, state);
        throw error;
      }
    });
  }

  /**
   * Gives back the slot a join reserved when its persist did not happen. THE CODE STAYS SPENT: the owner sees
   * the share used with no key behind it and mints another. The burn is written best-effort, because the disk
   * that just failed may still take the smaller write.
   */
  async release(reservation: Reservation): Promise<void> {
    this.#held.delete(reservation.reservationId);
    if (this.#state === undefined) return;
    // Through the queue, like every other write of the shares, and of what memory holds NOW: a write of a document
    // captured earlier could land after a mint and switch off the guard for the code that mint made.
    await this.#persistShares().catch(() => undefined);
  }

  // ── The owner: shares ────────────────────────────────────────────────────────────────────────────

  /** Makes a share. The code is in the answer and nowhere else, ever: only its SHA-256 is kept. */
  async mint(request: RegistryShareMintRequest): Promise<RegistryShareMintResponse> {
    await this.ready();
    // The link is checked BEFORE a code is made: a machine with nowhere to point a link spends nothing.
    const target = this.deps.links.target();
    if (target.kind === 'unavailable') throw new RegistryMemberRefusal('share_link_unavailable', target.reason);
    return await this.#serially(async () => {
      // Read inside the queue: a registry deleted or a member revoked a moment ago is not minted for.
      const known = await this.deps.registries.knownIds();
      const state = this.#loaded();
      const now = this.deps.now();
      const missing = request.registryIds.filter(id => !known.has(id));
      if (missing.length > 0)
        throw new RegistryMemberRefusal(
          'registry_unknown',
          `There is no registry ${missing.join(', ')} on this machine.`,
        );
      const live = state.shares.shares.filter(share => shareState(share, now) === 'live').length;
      if (live >= REGISTRY_MAX_LIVE_SHARES)
        throw new RegistryMemberRefusal(
          'shares_full',
          `${String(REGISTRY_MAX_LIVE_SHARES)} shares are live at once. End one, or wait for one to expire.`,
        );
      if (pruneShares(state.shares, now).shares.length >= REGISTRY_SHARES_LISTED_MAX)
        throw new RegistryMemberRefusal(
          'shares_full',
          `${String(REGISTRY_SHARES_LISTED_MAX)} shares are stored. Old ones are forgotten after 30 days; end some, or try again later.`,
        );
      if (request.newPasskey === true && request.uses.kind === 'multi')
        throw new RegistryMemberRefusal(
          'new_passkey_multi',
          'A new passkey can be approved for one invite at a time. Make a single-use invite for each browser.',
        );
      const who = this.#whoFor(request.member, request.uses, now);
      const existing = who.existing;
      if (new Set([...(existing?.registryIds ?? []), ...request.registryIds]).size > REGISTRY_SHARE_MAX_REGISTRIES)
        throw new RegistryMemberRefusal(
          'registries_full',
          `A member can read at most ${String(REGISTRY_SHARE_MAX_REGISTRIES)} registries.`,
        );
      const code = RegistryShareCodeSchema.parse(`fy_share_${randomText(this.deps.crypto)}`);
      const share: StoredShare = {
        shareId: `shr_${randomText(this.deps.crypto)}`,
        codeSha256: this.deps.hasher.hex(code),
        memberId: who.memberId,
        memberLabel: who.label,
        memberKind: who.kind,
        registryIds: [...request.registryIds],
        createdAt: instant(now),
        ...(request.expiresIn === undefined
          ? {}
          : { expiresAt: instant(now + REGISTRY_SHARE_EXPIRY_SECONDS[request.expiresIn] * 1_000) }),
        uses: request.uses,
        used: 0,
        state: 'live',
        ...(request.newPasskey === true ? { newPasskey: true } : {}),
        usedBy: [],
        successes: [],
      };
      const before = state.shares;
      const shares: SharesDocument = { ...before, shares: [...before.shares, share] };
      try {
        await this.#applyShares(shares, before);
      } catch (error) {
        this.#withdraw(share.shareId);
        throw error;
      }
      return {
        share: shareView(share, now),
        code,
        link: shareLinkUrl(target.appOrigin, {
          daemonUrl: target.daemonUrl,
          daemonId: DaemonIdSchema.parse(target.daemonId),
          code,
        }),
        ...(existing !== undefined && !existing.keys.some(key => key.passkeyCount > 0) ? { noPasskeyLeft: true } : {}),
      };
    });
  }

  /**
   * The owner's mark on a live single-use invite: "They need a new passkey" (D8), or taking it off again. Only the
   * owner calls this (the route claims a fresh passkey for putting it ON; taking it off only narrows). A code that is
   * not live or is used up many times over cannot carry it.
   */
  async markNewPasskey(shareId: string, on: boolean): Promise<RegistryShareView> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const now = this.deps.now();
      const share = state.shares.shares.find(entry => entry.shareId === shareId);
      if (share === undefined) throw new RegistryMemberRefusal('share_unknown', 'There is no such share.');
      if (shareState(share, now) !== 'live')
        throw new RegistryMemberRefusal('share_not_live', 'That invite is no longer open, so it cannot be changed.');
      if (on && share.uses.kind === 'multi')
        throw new RegistryMemberRefusal(
          'new_passkey_multi',
          'A new passkey can be approved for one invite at a time. Make a single-use invite for each browser.',
        );
      if ((share.newPasskey === true) === on) return shareView(share, now);
      const next: StoredShare = { ...share, newPasskey: on };
      await this.#applyShares(this.#sharesWith(state.shares, next), state.shares);
      return shareView(next, now);
    });
  }

  async listShares(): Promise<RegistryShareList> {
    await this.ready();
    return { shares: [...listedShares(this.#loaded().shares.shares, this.deps.now())] };
  }

  /** Ends a share early. A share already over is answered as it is. */
  async endShare(shareId: string): Promise<RegistryShareView> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const now = this.deps.now();
      const share = state.shares.shares.find(entry => entry.shareId === shareId);
      if (share === undefined) throw new RegistryMemberRefusal('share_unknown', 'There is no such share.');
      this.#void(reservation => reservation.shareId === shareId);
      if (shareState(share, now) !== 'live') return shareView(share, now);
      const ended: StoredShare = { ...share, state: 'ended', endedAt: instant(now) };
      await this.#applyShares(this.#sharesWith(state.shares, ended), state.shares);
      return shareView(ended, now);
    });
  }

  // ── The owner: members ───────────────────────────────────────────────────────────────────────────

  /** The people. Given a `name`, also which of them holds that user ID (or has it reserved), for "already in". */
  async listMembers(name?: string): Promise<RegistryMemberList> {
    await this.ready();
    const members = this.#loaded().members.members.map(memberView);
    const holder = name === undefined ? undefined : this.#nameHolder(memberNameKey(name), this.deps.now());
    return holder === undefined ? { members } : { members, match: holder.memberId };
  }

  async renameMember(memberId: string, label: string): Promise<RegistryMemberView> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const member = this.#member(state, memberId);
      const holder = this.#nameHolder(memberNameKey(label), this.deps.now(), memberId);
      if (holder !== undefined) throw this.#taken(label, holder.memberId);
      const next: StoredMember = { ...member, label };
      await this.#applyMembers(this.#membersWith(state.members, next), state.members);
      // The label a not-yet-used share carries is the name the owner gave when minting; it follows the rename.
      const shares: SharesDocument = {
        ...this.#loaded().shares,
        shares: this.#loaded().shares.shares.map(share =>
          share.memberId === memberId ? { ...share, memberLabel: label } : share,
        ),
      };
      await this.#applyShares(shares, this.#loaded().shares);
      return memberView(next);
    });
  }

  /**
   * Removes a person: their record and every browser, and ends the shares that name them. The members file is
   * written first. Asked again after a failure of either write, in this process or after a restart, it finishes the job:
   * the person is gone in memory at once, and the invites that name them are ended on disk by the retry.
   *
   * Every browser goes exactly as removing one does (`closeKey`): its passkeys are forgotten, which tells the
   * passkeys-changed signal. Only once the record is gone from disk: a members write that failed leaves the person, and
   * their passkeys with them, for the next attempt; a shares write that failed after it does not keep them.
   */
  async revokeMember(memberId: string): Promise<RevokedMember> {
    await this.ready();
    return await this.#serially(async () => await this.#revokeNow(memberId));
  }

  /**
   * Removes every identity ONE sharing code made, in the same queue as the joins that make them, so one made a moment ago is
   * removed too and one still in flight is refused when it commits. A person who cannot be removed is named and the rest still
   * go; asking again finishes the ones that failed. The code itself is left as it is (ending it is its own act).
   */
  async removeIdentitiesOf(shareId: string): Promise<RegistryShareIdentitiesRemoved> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const unfinished = [...this.#unfinishedOf].filter(([, code]) => code === shareId).map(([person]) => person);
      const ids = [
        ...new Set([
          ...state.members.members.filter(member => member.viaShareId === shareId).map(member => member.memberId),
          ...unfinished,
        ]),
      ];
      if (ids.length === 0 && !state.shares.shares.some(share => share.shareId === shareId))
        throw new RegistryMemberRefusal('share_unknown', 'There is no such share.');
      // A join that was admitted but has not committed must not make an identity after this answer.
      this.#void(reservation => reservation.shareId === shareId);
      const failed: { memberId: string; message: string }[] = [];
      let removed = 0;
      for (const memberId of ids) {
        try {
          await this.#revokeNow(memberId, { keepIfUnsaved: true });
          this.#unfinishedOf.delete(memberId);
          removed += 1;
        } catch {
          this.#unfinishedOf.set(memberId, shareId);
          failed.push({ memberId, message: 'The machine could not save that removal. Try again.' });
        }
      }
      return { shareId, removed, failed };
    });
  }

  /**
   * {@link RegistryMemberService.revokeMember} inside the queue. `keepIfUnsaved` is for a removal in bulk: a person whose
   * members write failed STAYS in memory (and so in the owner's list), because the disk still has them and memory must
   * match it; their sessions are closed either way, and asking again finishes the job.
   */
  async #revokeNow(memberId: string, options: { readonly keepIfUnsaved?: boolean } = {}): Promise<RevokedMember> {
    {
      const state = this.#loaded();
      const member = state.members.members.find(entry => entry.memberId === memberId);
      const named = state.shares.shares.filter(
        share => share.uses.kind === 'single' && share.memberId === memberId && share.state === 'live',
      );
      // Removal is final in memory at once, so a write that failed is finished by asking again, not by a restart.
      const unfinished = this.#unfinishedRemovals.has(memberId);
      if (member === undefined && named.length === 0 && !unfinished)
        throw new RegistryMemberRefusal('member_unknown', 'There is no such member.');
      this.#void(reservation => reservation.memberId === memberId);
      const members: MembersDocument = {
        ...state.members,
        members: state.members.members.filter(entry => entry.memberId !== memberId),
      };
      const shares = this.#ended(state.shares, share => share.uses.kind === 'single' && share.memberId === memberId);
      this.#state = { members, shares };
      let failure: unknown;
      let removedKeys: readonly string[] = [];
      let membersSaved = false;
      try {
        if (member !== undefined || unfinished) {
          await this.deps.members.write(members);
          removedKeys = member?.keys.map(key => key.keyId) ?? [];
        }
        membersSaved = true;
        if (shares !== state.shares || unfinished) {
          await this.deps.shares.write(shares);
          this.#wrote(shares);
        }
        this.#unfinishedRemovals.delete(memberId);
        this.#removalPending.delete(memberId);
      } catch (error) {
        failure = error;
        if (options.keepIfUnsaved === true && !membersSaved) {
          // The record goes back so the owner sees it and can retry, but the person stays denied: the denial comes first.
          this.#removalPending.add(memberId);
          this.#revert(members, shares, state);
        } else this.#unfinishedRemovals.add(memberId);
      }
      // Closing what is open does not wait on a write: the person's access is already gone in memory.
      await this.deps.sessions.closeMember(memberId);
      for (const keyId of removedKeys) await this.deps.sessions.closeKey(memberId, keyId);
      if (failure !== undefined) throw failure;
      return { memberId, keysRemoved: member?.keys.length ?? 0, sharesEnded: named.length };
    }
  }

  /** Removes one browser of a member; the member and the other browsers stay. */
  async removeKey(memberId: string, keyId: string): Promise<RemovedMemberKey> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const member = this.#member(state, memberId);
      if (!member.keys.some(key => key.keyId === keyId))
        throw new RegistryMemberRefusal('member_key_unknown', 'That member has no such browser.');
      const next: StoredMember = { ...member, keys: member.keys.filter(key => key.keyId !== keyId) };
      await this.#applyMembers(this.#membersWith(state.members, next), state.members);
      await this.deps.sessions.closeKey(memberId, keyId);
      return { memberId, keyId };
    });
  }

  /** Takes one registry away from a member, and from the shares that would give it back. */
  async removeRegistry(memberId: string, registryId: string): Promise<RemovedMemberRegistry> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const member = this.#member(state, memberId);
      if (!member.registryIds.includes(registryId))
        throw new RegistryMemberRefusal('registry_unknown', 'That member cannot read such a registry.');
      this.#void(
        reservation => reservation.memberId === memberId && reservedRegistry(reservation).includes(registryId),
      );
      const next: StoredMember = { ...member, registryIds: member.registryIds.filter(id => id !== registryId) };
      await this.#applyMembers(this.#membersWith(state.members, next), state.members);
      const before = this.#loaded().shares;
      await this.#applyShares(
        this.#withoutRegistry(before, registryId, share => share.memberId === memberId),
        before,
      );
      await this.deps.sessions.closeMember(memberId);
      return { memberId, registryId };
    });
  }

  /**
   * A registry was deleted: it leaves every member and every share. Called BEFORE the registry's own file is
   * written, so a failure in between leaves people without a registry that still exists, never with a name for
   * one that is gone.
   */
  async forgetRegistry(registryId: string): Promise<void> {
    await this.ready();
    await this.#serially(async () => {
      const state = this.#loaded();
      this.#void(reservation => reservedRegistry(reservation).includes(registryId));
      const members: MembersDocument = {
        ...state.members,
        members: state.members.members.map(member =>
          member.registryIds.includes(registryId)
            ? { ...member, registryIds: member.registryIds.filter(id => id !== registryId) }
            : member,
        ),
      };
      const affected = state.members.members.filter(member => member.registryIds.includes(registryId));
      if (affected.length > 0) await this.#applyMembers(members, state.members);
      const before = this.#loaded().shares;
      const shares = this.#withoutRegistry(before, registryId, () => true);
      if (shares !== before) await this.#applyShares(shares, before);
      // After the writes, like a removal: a session that was reading the registry stops with it.
      for (const member of affected) await this.deps.sessions.closeMember(member.memberId);
    });
  }

  // ── The member's own session (phase 2b-2) ──────────────────────────────────────────────────────────

  /** One browser as it stands NOW, or `undefined` when its key, its member or the store is gone, or time ended the key. */
  async access(keyId: string): Promise<MemberAccess | undefined> {
    await this.ready();
    return this.accessNow(keyId);
  }

  /** Gate and the kernel watch re-read the same loaded member document synchronously. */
  accessNow(keyId: string): MemberAccess | undefined {
    if (this.#state === undefined) return undefined;
    const now = this.deps.now();
    for (const member of this.#loaded().members.members) {
      if (this.#removalPending.has(member.memberId)) continue;
      const key = member.keys.find(entry => entry.keyId === keyId);
      if (key !== undefined && keyExpired(key, now)) return undefined;
      if (key !== undefined)
        return {
          memberId: member.memberId,
          keyId,
          label: member.label,
          memberKey: key.memberKey,
          clientName: key.clientName,
          registryIds: member.registryIds,
          passkeyCount: key.passkeyCount,
          ...(key.passkeyWindowEndsAt === undefined ? {} : { passkeyWindowEndsAt: key.passkeyWindowEndsAt }),
        };
    }
    return undefined;
  }

  #projection: MembersDocument | undefined;
  #projectionGeneration = 0;

  generation(): number {
    const current = this.#state?.members;
    if (current !== this.#projection) {
      this.#projection = current;
      this.#projectionGeneration += 1;
    }
    return this.#projectionGeneration;
  }

  /** The ids of every browser one person holds; none when the person is not here. */
  async keyIdsOf(memberId: string): Promise<readonly string[]> {
    await this.ready();
    const member = this.#loaded().members.members.find(entry => entry.memberId === memberId);
    return member?.keys.map(key => key.keyId) ?? [];
  }

  /** Files that a browser was just seen, at most once a {@link LAST_SEEN_GRANULARITY_MS}; idle expiry counts in days. */
  async touchKey(keyId: string): Promise<void> {
    await this.ready();
    await this.#serially(async () => {
      const state = this.#loaded();
      const now = this.deps.now();
      const found = this.#find(state.members, keyId);
      if (found === undefined || keyExpired(found.key, now)) return;
      const seen = found.key.lastSeenAt === undefined ? undefined : Date.parse(found.key.lastSeenAt);
      if (seen !== undefined && now - seen < LAST_SEEN_GRANULARITY_MS) return;
      await this.#applyMembers(
        this.#withKey(state.members, found, { ...found.key, lastSeenAt: instant(now) }),
        state.members,
      );
    });
  }

  /** A passkey was filed for this browser: it can do more than register now. Answers the new count. */
  async passkeyAdded(keyId: string): Promise<number> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const found = this.#find(state.members, keyId);
      if (found === undefined)
        throw new RegistryMemberRefusal('member_key_unknown', 'That browser is no longer registered.');
      const passkeyCount = Math.min(found.key.passkeyCount + 1, MEMBER_PASSKEYS_MAX);
      await this.#applyMembers(this.#withKey(state.members, found, { ...found.key, passkeyCount }), state.members);
      return passkeyCount;
    });
  }

  // ── Time ─────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Removes the browsers time has ended: a key with no passkey when its window closed, and a key unused for
   * 90 days. Answers the keys it removed. The sessions of a removed key are closed after the write.
   */
  async sweep(): Promise<readonly RemovedKey[]> {
    await this.ready();
    return await this.#serially(async () => {
      const state = this.#loaded();
      const now = this.deps.now();
      const swept = sweepMembers(state.members, now);
      const forgotten = pruneShares(state.shares, now);
      if (swept.members === state.members && forgotten === state.shares) return [];
      if (swept.members !== state.members) await this.#applyMembers(swept.members, state.members);
      if (forgotten !== state.shares) await this.#applyShares(forgotten, this.#loaded().shares);
      for (const key of swept.removed) await this.deps.sessions.closeKey(key.memberId, key.keyId);
      return swept.removed;
    });
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────────

  #loaded(): State {
    if (this.#state === undefined) throw new RegistryMemberRefusal('store_damaged', 'the member store was not read');
    return this.#state;
  }

  #nameKeys(document: MembersDocument): ReadonlySet<string> {
    return new Set(document.members.map(member => memberNameKey(member.label)));
  }

  /**
   * Who holds a user ID: the member who has it, else the person a live share is waiting for, else a join in
   * flight. `except` is somebody renaming themselves, who cannot collide with their own name. A name nobody
   * holds is free.
   */
  #nameHolder(key: string, now: number, except?: string): { memberId: string; label: string } | undefined {
    // A reservation is the person the owner NAMED and is waiting for: it wins over a member that happens to hold the same name.
    const reserved = this.#reservations(now, except).find(entry => memberNameKey(entry.label) === key);
    if (reserved !== undefined) return reserved;
    return this.#loaded().members.members.find(
      entry => entry.memberId !== except && memberNameKey(entry.label) === key,
    );
  }

  /** The user IDs reserved for people who have not joined yet: a live named invitation, or a join of one in flight. */
  #reservations(now: number, except?: string): readonly { memberId: string; label: string }[] {
    const state = this.#loaded();
    const joined = new Set(state.members.members.map(entry => entry.memberId));
    const waiting = state.shares.shares
      .filter(
        share =>
          share.uses.kind === 'single' &&
          share.memberId !== except &&
          !joined.has(share.memberId) &&
          shareState(share, now) === 'live',
      )
      .map(share => ({ memberId: share.memberId, label: share.memberLabel }));
    const inFlight = [...this.#held.values()].flatMap(({ reservation }) =>
      reservation.kind === 'join' &&
      reservation.sharing !== true &&
      reservation.memberId !== except &&
      !joined.has(reservation.memberId)
        ? [{ memberId: reservation.memberId, label: reservation.memberLabel }]
        : [],
    );
    return [...waiting, ...inFlight];
  }

  #reservedKeys(now: number, except?: string): ReadonlySet<string> {
    return new Set(this.#reservations(now, except).map(entry => memberNameKey(entry.label)));
  }

  #taken(name: string, memberId: string): RegistryMemberRefusal {
    return new RegistryMemberRefusal(
      'member_exists',
      `Someone here already has the user ID ${name}. Pick another.`,
      memberId,
    );
  }

  /**
   * Who a share is for. A `{ name }` reaches whoever holds that user ID, member or reserved, and otherwise makes
   * and reserves a new person; the older `new` arm is refused when the name is taken, so no mint ever makes a
   * second person of the same name.
   */
  #whoFor(
    member: RegistryShareMintRequest['member'],
    uses: RegistryShareMintRequest['uses'],
    now: number,
  ): {
    readonly kind: 'new' | 'existing';
    readonly memberId: string;
    readonly label: string;
    readonly existing: StoredMember | undefined;
  } {
    const state = this.#loaded();
    if (uses.kind === 'multi') {
      // SHARING MODE: the name is the CODE's, not a person's. Nobody holds or reserves it, and every exchange makes its own
      // person named after it, so there is no one for the code to be "for" (the schema already refuses an existing member).
      if ('kind' in member && member.kind === 'existing')
        throw new RegistryMemberRefusal('share_refused', 'A sharing code makes a new identity for each person.');
      const label = 'kind' in member ? member.label : member.name;
      return { kind: 'new', memberId: `mbr_${randomText(this.deps.crypto)}`, label, existing: undefined };
    }
    if ('kind' in member && member.kind === 'existing') {
      const found = state.members.members.find(entry => entry.memberId === member.memberId);
      if (found === undefined) throw new RegistryMemberRefusal('member_unknown', 'There is no such member.');
      return { kind: 'existing', memberId: found.memberId, label: found.label, existing: found };
    }
    const name = 'kind' in member ? member.label : member.name;
    const holder = this.#nameHolder(memberNameKey(name), now);
    if (holder === undefined)
      return { kind: 'new', memberId: `mbr_${randomText(this.deps.crypto)}`, label: name, existing: undefined };
    if ('kind' in member) throw this.#taken(name, holder.memberId);
    const found = state.members.members.find(entry => entry.memberId === holder.memberId);
    return { kind: found === undefined ? 'new' : 'existing', ...holder, existing: found };
  }

  #member(state: State, memberId: string): StoredMember {
    const member = state.members.members.find(entry => entry.memberId === memberId);
    if (member === undefined) throw new RegistryMemberRefusal('member_unknown', 'There is no such member.');
    return member;
  }

  #find(document: MembersDocument, keyId: string): { member: StoredMember; key: StoredMemberKey } | undefined {
    for (const member of document.members) {
      const key = member.keys.find(entry => entry.keyId === keyId);
      if (key !== undefined) return { member, key };
    }
    return undefined;
  }

  #withKey(document: MembersDocument, found: { member: StoredMember }, key: StoredMemberKey): MembersDocument {
    return this.#membersWith(document, {
      ...found.member,
      keys: found.member.keys.map(entry => (entry.keyId === key.keyId ? key : entry)),
    });
  }

  #membersWith(document: MembersDocument, next: StoredMember): MembersDocument {
    return { ...document, members: document.members.map(entry => (entry.memberId === next.memberId ? next : entry)) };
  }

  #sharesWith(document: SharesDocument, next: StoredShare): SharesDocument {
    return { ...document, shares: document.shares.map(entry => (entry.shareId === next.shareId ? next : entry)) };
  }

  /** The shares matching `which` and still live, ended. Same object when none were. */
  #ended(document: SharesDocument, which: (share: StoredShare) => boolean): SharesDocument {
    if (!document.shares.some(share => share.state === 'live' && which(share))) return document;
    return {
      ...document,
      shares: document.shares.map(share =>
        share.state === 'live' && which(share)
          ? { ...share, state: 'ended', endedAt: instant(this.deps.now()) }
          : share,
      ),
    };
  }

  /** The registry out of every share `which` picks; a live share left holding nothing is ended. */
  #withoutRegistry(
    document: SharesDocument,
    registryId: string,
    which: (share: StoredShare) => boolean,
  ): SharesDocument {
    if (!document.shares.some(share => which(share) && share.registryIds.includes(registryId))) return document;
    return {
      ...document,
      shares: document.shares.map(share => {
        if (!which(share) || !share.registryIds.includes(registryId)) return share;
        const registryIds = share.registryIds.filter(id => id !== registryId);
        return {
          ...share,
          registryIds,
          ...(registryIds.length === 0 && share.state === 'live'
            ? { state: 'ended' as const, endedAt: instant(this.deps.now()) }
            : {}),
        };
      }),
    };
  }

  /** Memory first, then disk; a failed write puts memory back unless something else has changed it. */
  async #applyMembers(next: MembersDocument, before: MembersDocument): Promise<void> {
    const state = this.#loaded();
    this.#state = { ...state, members: next };
    try {
      await this.deps.members.write(next);
    } catch (error) {
      if (this.#state.members === next) this.#state = { ...this.#state, members: before };
      throw error;
    }
  }

  /**
   * A mint whose write failed takes ITS share out of the document memory holds NOW, found by id. A write that overlapped it may
   * already have swapped the document (an admission on an earlier share), and the next queued write saves whatever memory holds:
   * the failed share must not be in it, and what else changed meanwhile must stay.
   */
  #withdraw(shareId: string): void {
    const current = this.#loaded();
    if (!current.shares.shares.some(entry => entry.shareId === shareId)) return;
    this.#state = {
      ...current,
      shares: { ...current.shares, shares: current.shares.shares.filter(entry => entry.shareId !== shareId) },
    };
  }

  async #applyShares(requested: SharesDocument, before: SharesDocument): Promise<void> {
    const state = this.#loaded();
    const next = pruneShares(requested, this.deps.now());
    // A share already live was opened when it was made or loaded, and is only CLOSED once a write has committed: memory says
    // "ended" while the write is pending or failing, and a failure puts the share back to joinable, so a link a page held
    // stays known about the whole time. A NEW share is opened only once its write has succeeded, and before the answer that
    // carries its link: a failed mint hands out no link and so leaves no interval behind.
    this.#state = { ...state, shares: next };
    try {
      await this.deps.shares.write(next);
    } catch (error) {
      if (this.#state.shares === next) this.#state = { ...this.#state, shares: before };
      throw error;
    }
    this.#open(next);
    this.#wrote(next);
  }

  /**
   * A use filed: a sharing code COUNTS the exchange now (see {@link exchanged}); a single-use code was burned at admission and
   * only lists who used it. The history is a window of the latest few, so it can never outgrow the schema.
   */
  #usedBy(document: SharesDocument, shareId: string, use: StoredShare['usedBy'][number], now: number): SharesDocument {
    return {
      ...document,
      shares: document.shares.map(share => {
        if (share.shareId !== shareId) return share;
        return share.uses.kind === 'multi'
          ? exchanged(share, use, now)
          : { ...share, usedBy: [...share.usedBy, use].slice(-REGISTRY_SHARE_HISTORY_MAX) };
      }),
    };
  }

  /**
   * Puts `before` back for each side that is still what a failed write set, so a later change is not undone. `shares` is
   * `undefined` when the shares reached the disk: that spend stays (burn first) and only the member goes back.
   */
  #revert(members: MembersDocument, shares: SharesDocument | undefined, before: State): void {
    const current = this.#loaded();
    this.#state = {
      members: current.members === members ? before.members : current.members,
      shares: shares !== undefined && current.shares === shares ? before.shares : current.shares,
    };
  }

  #tell(use: CrossMemberUse): void {
    void this.deps.audit
      .record({
        event: 'registry.share.cross-member',
        actor: { kind: 'anonymous' },
        subject: use.shareId,
        outcome: 'succeeded',
        detail: { memberId: use.memberId, shareMemberId: use.shareMemberId },
      })
      .catch(() => undefined);
  }

  #serially<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => undefined);
    return result;
  }
}
