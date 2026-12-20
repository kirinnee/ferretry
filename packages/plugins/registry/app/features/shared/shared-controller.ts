/**
 * Everything a registry MEMBER does in this browser, behind injected ports: join a publisher from a share
 * link, add the one passkey inside the window, unlock, read what is shared, open an item, leave.
 *
 * THE RULES THIS ENFORCES, each of them a test:
 *
 * - The keys for a publisher are minted per publisher and held in memory until the publisher answers
 *   `joined`. A refused or unreachable join leaves nothing in the key store.
 * - The publisher is proved against the link's fingerprint before the code is sent (the session refuses to
 *   key a channel to anything else), and a `joined` that names another publisher is not believed.
 * - A refused key (`4403`, or `401` on an open session) is MARKED, never deleted. Only the person's own tap
 *   (`forget`, `leave`) removes a key.
 * - Nothing is shown before it verifies: every manifest and every item is checked against the publisher.
 */

import {
  type JoinProofOptions,
  type MemberJoinProof,
  parseShareFragment,
  revealHidden,
  SHARED_REGISTRY_FILE_FORMAT,
  type SharedRegistryItem,
  type SharedRegistryManifest,
  type SharedRegistryManifestEntry,
  type SharedMe,
  type SharedRedeemResponse,
  type ShareLinkSeed,
  type SignedRegistryItemVersions,
  type SignedRegistryManifest,
} from '../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import type { RelayCrypto } from '@ferretry/app';
import {
  verifyRegistryItem,
  verifyRegistryItemAgainstVersions,
  verifySignedRegistryItemVersions,
  verifySignedRegistryManifest,
} from '../../lib/registry-signature.ts';
import type { MemberClient } from '../../lib/member-client.ts';
import type { MemberKeyStore, MemberSubscription, MintedMemberKeys } from '../../lib/member-keys.ts';
import { olderCopySentence, type SavedCopies, type SavedCopy } from '../../lib/saved-copies.ts';
import {
  assertPasskey,
  type CredentialsPort,
  createPasskey,
  PasskeyCeremonyError,
  passkeySentence,
} from '@ferretry/app';
import type { JoinOptionsResult, JoinResult } from '../../lib/member-transport.ts';
import type { OpenedRegistryFile } from '../registries/registry-install-model.ts';
import {
  leavePublisher,
  passkeyOptions,
  readMe,
  readSharedItem,
  readSharedManifest,
  readSharedVersions,
  redeemShare,
  registerPasskey,
  unlockMember,
  unlockOptions,
} from './shared-api.ts';
import {
  isKeyRefused,
  JOIN_REFUSED_SENTENCE,
  NOT_A_SHARE_LINK,
  NOT_SHOWN_SENTENCE,
  type Problem,
  problemFor,
  redeemRefusal,
  refusedCopyExpired,
} from './shared-model.ts';

/** An item that did not verify against its signed manifest: its sentence is shown, the item never is. */
class ItemNotVerifiedError extends Error {}

export const PASSKEY_NOT_USABLE = 'This browser could not use a passkey for this invite. Try again.';
const COULD_NOT_REACH = 'Could not reach the publisher. Check you are online, then try again.';

export const ITEM_NOT_THE_LISTED_ONE = 'This item is not the one the registry lists, so it was not opened.';

export const VERSIONS_NOT_THE_LISTED_ONES =
  'This list of versions is not the one for this registry, so it was not used. Nothing was changed.';

/** One version of an item, verified, ready to be previewed over an install of it. */
export interface UpdateSource {
  readonly item: SharedRegistryItem;
  readonly manifest: SharedRegistryManifest;
  readonly signedManifest: SignedRegistryManifest;
  /** Present exactly when `item` is not the version the manifest lists as current. */
  readonly signedVersions?: SignedRegistryItemVersions;
  /** The digest this version has in this registry, which the installing machine's own answer must match. */
  readonly expectedDigest: string;
}

export interface OpenedItemValue {
  readonly notice?: string;
  readonly item: SharedRegistryItem;
  readonly opened: OpenedRegistryFile;
  /** The manifest line the item verified against: everything shown is built from this and the item, never from the tap. */
  readonly entry: SharedRegistryManifestEntry;
}

export interface SharedControllerPorts {
  readonly savedCopies?: SavedCopies;
  readonly keys: MemberKeyStore;
  readonly mint: () => Promise<MintedMemberKeys>;
  readonly join: (options: {
    readonly seed: ShareLinkSeed;
    readonly clientName: string;
    readonly keys: MintedMemberKeys;
    /** One of the person's passkeys signing the publisher's challenge; absent on a first join. */
    readonly passkey?: MemberJoinProof;
  }) => Promise<JoinResult>;
  /**
   * Asks the publisher what joining with this link needs, spending nothing. Absent, the controller joins as it
   * always did (an app built without the question, or a publisher that does not know it).
   */
  readonly joinOptions?: (options: {
    readonly seed: ShareLinkSeed;
    readonly keys: MintedMemberKeys;
  }) => Promise<JoinOptionsResult>;
  readonly openClient: (subscription: MemberSubscription) => Promise<MemberClient>;
  readonly credentials: CredentialsPort;
  readonly origin: string;
  readonly crypto: RelayCrypto;
  readonly now: () => Date;
  /** What this browser calls itself to a publisher. */
  readonly clientName: () => string;
  /** Whether this browser has passkeys at all; the browser's own answer by default. */
  readonly passkeysSupported?: boolean;
}

/** What a share link in the address bar came to. */
export type BeginResult =
  | { readonly kind: 'invalid'; readonly sentence: string }
  | { readonly kind: 'new'; readonly seed: ShareLinkSeed }
  | { readonly kind: 'known'; readonly seed: ShareLinkSeed; readonly subscription: MemberSubscription };

/** How a join ended once the publisher was asked to file this browser. */
export type JoinEnd =
  /** `proved`: one of the person's existing passkeys vouched for this browser first (a later invite). */
  | { readonly kind: 'joined'; readonly subscription: MemberSubscription; readonly proved: boolean }
  | { readonly kind: 'refused'; readonly sentence: string }
  | { readonly kind: 'unreachable'; readonly sentence: string }
  | { readonly kind: 'unsupported'; readonly sentence: string };

/** The person's passkey could not vouch for this browser here: none on this device, dismissed, or not the right one. */
export interface NoPasskeyHere {
  readonly kind: 'no-passkey';
  readonly memberLabel: string;
}

/**
 * A later invite for someone who already has a passkey: the publisher wants one of theirs first. `prove` is run on
 * the person's NEXT tap (a passkey prompt needs its own tap, and the challenge it signs lives two minutes), and
 * holds the keys this browser made, because the challenge was issued for exactly them.
 */
export interface ProveStep {
  readonly kind: 'prove';
  readonly memberLabel: string;
  readonly prove: () => Promise<JoinEnd | NoPasskeyHere>;
}

export type JoinOutcome = JoinEnd | ProveStep;

/** One call to a publisher: it worked, the publisher refused the KEY, or it failed for a stated reason. */
export type Attempt<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed'; readonly problem: Problem };

export interface SharedRegistryView {
  readonly saved?: SavedCopy;
  readonly offline?: boolean;
  readonly notice?: string;
  readonly registryId: string;
  readonly name: string;
  readonly revision: number;
  /** Absent when the manifest did not verify: then `problem` says so and nothing else is shown. */
  readonly signed?: SignedRegistryManifest;
  readonly manifest?: SharedRegistryManifest;
  readonly problem?: string;
}

export interface SharedBrowse {
  /** Only present when the publisher answered; a saved list is never an authentication answer. */
  readonly me?: SharedMe;
  readonly notice?: string;
  readonly registries: readonly SharedRegistryView[];
}

export interface RedeemOutcome {
  readonly kind: 'added' | 'refused';
  readonly response?: SharedRedeemResponse;
  readonly sentence?: string;
}

export class SharedController {
  readonly #ports: SharedControllerPorts;
  readonly #clients = new Map<string, Promise<MemberClient>>();

  constructor(ports: SharedControllerPorts) {
    this.#ports = ports;
  }

  /** Every publisher this browser belongs to, refused ones included. */
  async list(): Promise<readonly MemberSubscription[]> {
    const subscriptions = await this.#ports.keys.list();
    await this.#ports.savedCopies?.retainPublishers(
      subscriptions.filter(sub => !refusedCopyExpired(sub, this.#ports.now())).map(sub => sub.daemonId),
    );
    return subscriptions;
  }

  /** Reads a link's fragment and says whether this browser already has a key for that publisher. */
  async begin(fragment: string): Promise<BeginResult> {
    let seed: ShareLinkSeed;
    try {
      seed = parseShareFragment(fragment);
    } catch {
      return { kind: 'invalid', sentence: NOT_A_SHARE_LINK };
    }
    const subscription = await this.#ports.keys.load(seed.daemonId);
    return subscription === undefined ? { kind: 'new', seed } : { kind: 'known', seed, subscription };
  }

  /** Joins a publisher with fresh keys. A key is saved only after `joined`. */
  async join(seed: ShareLinkSeed): Promise<JoinOutcome> {
    let keys: MintedMemberKeys;
    try {
      keys = await this.#ports.mint();
    } catch (error) {
      return { kind: 'unsupported', sentence: error instanceof Error ? error.message : 'This browser cannot join.' };
    }
    const asked = this.#ports.joinOptions === undefined ? undefined : await this.#ports.joinOptions({ seed, keys });
    if (asked?.kind === 'refused') return { kind: 'refused', sentence: JOIN_REFUSED_SENTENCE };
    if (asked?.kind === 'unreachable') return { kind: 'unreachable', sentence: COULD_NOT_REACH };
    if (asked?.kind === 'answer' && asked.answer.kind === 'challenge') {
      const { memberLabel, options } = asked.answer;
      return { kind: 'prove', memberLabel, prove: async () => await this.#prove(seed, keys, memberLabel, options) };
    }
    return await this.#file(seed, keys);
  }

  /** The person's tap: one of their passkeys signs the challenge, and the join carries the assertion. */
  async #prove(
    seed: ShareLinkSeed,
    keys: MintedMemberKeys,
    memberLabel: string,
    options: JoinProofOptions,
  ): Promise<JoinEnd | NoPasskeyHere> {
    let passkey: MemberJoinProof;
    try {
      passkey = await assertPasskey(this.#ports.credentials, options, this.#ports.passkeysSupported);
    } catch (error) {
      // A browser says "dismissed", "timed out" and "no passkey matched" with one error on purpose, so all three are
      // the same answer here: this device cannot vouch for them.
      if (error instanceof PasskeyCeremonyError) {
        if (error.kind === 'cancelled' || error.kind === 'no-passkey') return { kind: 'no-passkey', memberLabel };
        return { kind: 'unsupported', sentence: passkeySentence(error.kind, this.#ports.origin) };
      }
      return { kind: 'unsupported', sentence: PASSKEY_NOT_USABLE };
    }
    const ended = await this.#file(seed, keys, passkey);
    // A refused proof (wrong passkey, an expired challenge) cannot be told from a dead code on the wire, and the code is
    // not spent either way: the person is sent to try again, which asks afresh.
    return ended.kind === 'refused' ? { kind: 'no-passkey', memberLabel } : ended;
  }

  /** Sends the `join` and, only after `joined`, keeps the keys. */
  async #file(seed: ShareLinkSeed, keys: MintedMemberKeys, passkey?: MemberJoinProof): Promise<JoinEnd> {
    const result = await this.#ports.join({
      seed,
      clientName: this.#ports.clientName(),
      keys,
      ...(passkey === undefined ? {} : { passkey }),
    });
    if (result.kind === 'refused') return { kind: 'refused', sentence: JOIN_REFUSED_SENTENCE };
    if (result.kind === 'unreachable') {
      return {
        kind: 'unreachable',
        sentence: result.maybeSpentUnheard
          ? 'The link may have been used, but no answer came back. If it does not work again, ask for a new one.'
          : COULD_NOT_REACH,
      };
    }
    const { response, carrier } = result;
    if (response.daemonId !== seed.daemonId) return { kind: 'refused', sentence: JOIN_REFUSED_SENTENCE };
    const subscription: MemberSubscription = {
      daemonId: response.daemonId,
      daemonName: response.daemonName,
      daemonUrl: carrier.kind === 'direct' ? carrier.daemonUrl : seed.daemonUrl,
      ownLabel: response.daemonName,
      keyId: response.keyId,
      memberId: response.memberId,
      memberLabel: response.label,
      status: 'active',
      joinedAt: this.#ports.now().toISOString(),
      passkeyWindowEndsAt: response.passkeyWindowEndsAt,
      unlockDays: response.memberUnlockDays,
      carriers: response.carriers,
      publicKey: keys.publicKey,
      boxKey: keys.boxKey,
      signingKey: keys.signingKey,
      boxPrivateKey: keys.boxPrivateKey,
    };
    this.#dropClient(subscription.daemonId);
    await this.#ports.savedCopies?.remove(subscription.daemonId);
    await this.#ports.keys.save(subscription);
    return { kind: 'joined', subscription, proved: passkey !== undefined };
  }

  /** The one passkey, made inside the window. */
  async addPasskey(subscription: MemberSubscription): Promise<Attempt<void>> {
    return await this.#attempt(subscription, async client => {
      const options = await passkeyOptions(client, this.#ports.origin);
      const registration = await createPasskey(this.#ports.credentials, options, this.#ports.passkeysSupported);
      await registerPasskey(client, registration);
    });
  }

  /** Unlocks this browser for the publisher's configured days. */
  async unlock(subscription: MemberSubscription): Promise<Attempt<string>> {
    return await this.#attempt(subscription, async client => {
      const options = await unlockOptions(client, this.#ports.origin);
      const assertion = await assertPasskey(this.#ports.credentials, options, this.#ports.passkeysSupported);
      return (await unlockMember(client, assertion)).unlockedUntil;
    });
  }

  /** Spends a share code with the key this browser already has. */
  async redeem(subscription: MemberSubscription, code: string): Promise<Attempt<RedeemOutcome>> {
    return await this.#attempt(subscription, async (client): Promise<RedeemOutcome> => {
      try {
        return { kind: 'added', response: await redeemShare(client, code) };
      } catch (error) {
        if (error instanceof DaemonCallError) {
          return { kind: 'refused', sentence: redeemRefusal(error, this.#ports.origin) };
        }
        throw error;
      }
    });
  }

  /** What is shared with this member, each manifest verified before it is returned. */
  async browse(subscription: MemberSubscription): Promise<Attempt<SharedBrowse>> {
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    const attempt = await this.#attempt(subscription, async client => {
      const me = await readMe(client);
      if (
        me.daemonId !== subscription.daemonId ||
        me.memberId !== subscription.memberId ||
        me.keyId !== subscription.keyId
      )
        throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
      const notice = await this.#rememberGrants(subscription, me);
      const registries: SharedRegistryView[] = [];
      for (const listed of me.registries) {
        registries.push(await this.#viewRegistry(client, subscription, listed));
      }
      return { me, registries, ...(notice === undefined ? {} : { notice }) };
    });
    if (attempt.kind !== 'failed' || attempt.problem.kind !== 'unreachable') return attempt;
    return (await this.savedBrowse(subscription)) ?? attempt;
  }

  /**
   * What the copies saved on this browser show of a publisher that cannot be reached: only registries this member may still
   * see, each flagged `offline` with the copy's own age. `undefined` when nothing is saved and nothing needs saying.
   */
  async savedBrowse(subscription: MemberSubscription): Promise<Attempt<SharedBrowse> | undefined> {
    if (this.#ports.savedCopies === undefined) return undefined;
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    const saved = await this.#ports.savedCopies.list(subscription.daemonId);
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    const allowed: SavedCopy[] = [];
    for (const copy of saved.value)
      if (await this.#copyAllowed(subscription, copy.signed.manifest.registryId)) allowed.push(copy);
    if (allowed.length === 0)
      return saved.notice === undefined
        ? undefined
        : { kind: 'failed', problem: { kind: 'unreachable', sentence: saved.notice } };
    return {
      kind: 'ok',
      value: {
        registries: allowed.map(copy => ({
          registryId: copy.signed.manifest.registryId,
          name: copy.signed.manifest.name,
          revision: copy.signed.manifest.revision,
          signed: copy.signed,
          manifest: copy.signed.manifest,
          saved: copy,
          offline: true,
        })),
        ...(saved.notice === undefined ? {} : { notice: saved.notice }),
      },
    };
  }

  /** One item, fetched at the version the verified manifest lists and verified against it. */
  async openItem(
    subscription: MemberSubscription,
    view: SharedRegistryView,
    entry: SharedRegistryManifestEntry,
  ): Promise<Attempt<OpenedItemValue>> {
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    if (!(await this.#copyAllowed(subscription, view.registryId))) return this.#removedGrant();
    const { signed, manifest } = view;
    if (signed === undefined || manifest === undefined) {
      return { kind: 'failed', problem: { kind: 'gone', sentence: NOT_SHOWN_SENTENCE } };
    }
    if (view.offline === true) return await this.#savedItem(subscription, view, entry);
    const attempt = await this.#attempt<OpenedItemValue>(subscription, async client => {
      let item: SharedRegistryItem;
      try {
        item = await readSharedItem(client, view.registryId, entry.itemId, entry.version);
      } catch (error) {
        if (error instanceof DaemonCallError && error.carrier !== true && error.code === 'registry_unknown')
          await this.#ports.savedCopies?.remove(subscription.daemonId, view.registryId);
        throw error;
      }
      const checked = await verifyRegistryItem(this.#ports.crypto, manifest, item);
      if (!checked.ok) throw new ItemNotVerifiedError(checked.reason);
      if (checked.value.itemId !== entry.itemId || item.itemVersion !== entry.version) {
        throw new ItemNotVerifiedError(ITEM_NOT_THE_LISTED_ONE);
      }
      if (!(await this.#membership(subscription))) throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
      if (!(await this.#copyAllowed(subscription, view.registryId)))
        throw new ItemNotVerifiedError('The publisher no longer shares this registry with you.');
      const saved = await this.#ports.savedCopies?.remember(subscription.daemonId, signed, item);
      if (!(await this.#membership(subscription))) throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
      if (!(await this.#copyAllowed(subscription, view.registryId)))
        throw new ItemNotVerifiedError('The publisher no longer shares this registry with you.');
      if (saved?.kind === 'older') throw new ItemNotVerifiedError(olderCopySentence(subscription.ownLabel));
      return {
        ...(saved?.notice === undefined ? {} : { notice: saved.notice }),
        item,
        entry: checked.value,
        opened: {
          manifest,
          file: {
            format: SHARED_REGISTRY_FILE_FORMAT,
            version: 1,
            exportedAt: this.#ports.now().toISOString(),
            signedManifest: signed,
            items: [item],
          },
        },
      };
    });
    return attempt.kind === 'failed' && attempt.problem.kind === 'unreachable'
      ? await this.#savedItem(subscription, view, entry)
      : attempt;
  }

  async #savedItem(
    subscription: MemberSubscription,
    view: SharedRegistryView,
    entry: SharedRegistryManifestEntry,
  ): Promise<Attempt<OpenedItemValue>> {
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    if (!(await this.#copyAllowed(subscription, view.registryId))) return this.#removedGrant();
    const copy = await this.#ports.savedCopies?.item(subscription.daemonId, view.registryId, entry.itemId);
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    if (!(await this.#copyAllowed(subscription, view.registryId))) return this.#removedGrant();
    if (copy?.value === undefined)
      return {
        kind: 'failed',
        problem: {
          kind: 'unreachable',
          sentence: copy?.notice ?? `Needs ${subscription.ownLabel}. This item has not been saved on this browser.`,
        },
      };
    const { signed, item } = copy.value;
    const checked = signed.manifest.items.find(
      candidate =>
        candidate.itemId === entry.itemId && candidate.version === entry.version && candidate.digest === entry.digest,
    );
    if (checked === undefined)
      return { kind: 'failed', problem: { kind: 'gone', sentence: olderCopySentence(subscription.ownLabel) } };
    return {
      kind: 'ok',
      value: {
        item,
        entry: checked,
        opened: {
          manifest: signed.manifest,
          file: {
            format: SHARED_REGISTRY_FILE_FORMAT,
            version: 1,
            exportedAt: this.#ports.now().toISOString(),
            signedManifest: signed,
            items: [item],
          },
        },
      },
    };
  }

  closeItem(daemonId: string, registryId: string, itemId: string): void {
    this.#ports.savedCopies?.closeItem(daemonId, registryId, itemId);
  }
  async removeSavedCopy(daemonId: string, registryId: string): Promise<string | undefined> {
    return await this.#ports.savedCopies?.remove(daemonId, registryId);
  }

  /** Membership records are separate from saved data; a cache cannot grant itself membership. */
  async #membership(subscription: MemberSubscription): Promise<boolean> {
    if (this.#ports.savedCopies === undefined) return true;
    const current = await this.#ports.keys.load(subscription.daemonId);
    if (current !== undefined && current.keyId === subscription.keyId) {
      if (current.status === 'active') return true;
      if (refusedCopyExpired(current, this.#ports.now())) await this.#ports.savedCopies.remove(subscription.daemonId);
    } else await this.#ports.savedCopies.remove(subscription.daemonId);
    return false;
  }

  /** Save authority FIRST. A failed copy deletion must not make a removed private registry available later. */
  async #rememberGrants(subscription: MemberSubscription, me: SharedMe): Promise<string | undefined> {
    if (this.#ports.savedCopies === undefined) return undefined;
    const current = await this.#ports.keys.load(subscription.daemonId);
    if (current === undefined || current.keyId !== subscription.keyId)
      throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
    const granted = me.registries.map(registry => registry.registryId);
    const removed = new Set(current.removedRegistryIds ?? []);
    for (const id of current.grantedRegistryIds ?? []) if (!granted.includes(id)) removed.add(id);
    for (const id of granted) removed.delete(id);
    // The current allow-list also rejects any older denial that has fallen out of this bounded recent set.
    await this.#ports.keys.save({
      ...current,
      grantedRegistryIds: granted,
      removedRegistryIds: [...removed].slice(-256),
    });
    return await this.#ports.savedCopies.retain(subscription.daemonId, granted);
  }

  async #copyAllowed(subscription: MemberSubscription, registryId: string): Promise<boolean> {
    if (this.#ports.savedCopies === undefined) return true;
    const current = await this.#ports.keys.load(subscription.daemonId);
    const allowed =
      current?.keyId === subscription.keyId &&
      current.removedRegistryIds?.includes(registryId) !== true &&
      current.grantedRegistryIds?.includes(registryId) === true;
    if (!allowed) await this.#ports.savedCopies.remove(subscription.daemonId, registryId);
    return allowed;
  }

  #removedGrant<T>(): Attempt<T> {
    return {
      kind: 'failed',
      problem: { kind: 'gone', sentence: 'The publisher no longer shares this registry with you.' },
    };
  }

  /**
   * The versions the publisher still offers for one item, signed. Believed only when it is signed by the publisher and
   * is for THIS registry, item and revision of the manifest this browser holds and has verified.
   */
  async versions(
    subscription: MemberSubscription,
    view: SharedRegistryView,
    itemId: string,
  ): Promise<Attempt<SignedRegistryItemVersions>> {
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    const { signed, manifest } = view;
    if (signed === undefined || manifest === undefined) {
      return { kind: 'failed', problem: { kind: 'gone', sentence: NOT_SHOWN_SENTENCE } };
    }
    if (view.offline === true) return this.#needsPublisher(subscription);
    const attempt = await this.#attempt(subscription, async client => {
      const list = await readSharedVersions(client, view.registryId, itemId);
      const checked = await verifySignedRegistryItemVersions(this.#ports.crypto, list);
      if (!checked.ok) throw new ItemNotVerifiedError(checked.reason);
      const { versions } = list;
      if (
        list.spki !== signed.spki ||
        versions.publisher !== manifest.publisher ||
        versions.registryId !== manifest.registryId ||
        versions.itemId !== itemId ||
        versions.revision !== manifest.revision
      )
        throw new ItemNotVerifiedError(VERSIONS_NOT_THE_LISTED_ONES);
      return list;
    });
    return attempt.kind === 'failed' && attempt.problem.kind === 'unreachable'
      ? this.#needsPublisher(subscription)
      : attempt;
  }

  /**
   * One version of an item, ready to install over an install of it. The current version is opened as a store row opens
   * it. Any other offered version needs the signed list it is offered in and is verified against it and the manifest.
   */
  async openVersion(
    subscription: MemberSubscription,
    view: SharedRegistryView,
    entry: SharedRegistryManifestEntry,
    version: number,
    signedVersions?: SignedRegistryItemVersions,
  ): Promise<Attempt<UpdateSource>> {
    if (!(await this.#membership(subscription))) return { kind: 'refused' };
    const { signed, manifest } = view;
    if (signed === undefined || manifest === undefined) {
      return { kind: 'failed', problem: { kind: 'gone', sentence: NOT_SHOWN_SENTENCE } };
    }
    if (version === entry.version) {
      const opened = await this.openItem(subscription, view, entry);
      if (opened.kind !== 'ok') return opened;
      const { item } = opened.value;
      return { kind: 'ok', value: { item, manifest, signedManifest: signed, expectedDigest: entry.digest } };
    }
    if (view.offline === true) return this.#needsPublisher(subscription);
    const attempt = await this.#attempt(subscription, async (client): Promise<UpdateSource> => {
      if (signedVersions === undefined) throw new ItemNotVerifiedError(VERSIONS_NOT_THE_LISTED_ONES);
      const item = await readSharedItem(client, view.registryId, entry.itemId, version);
      const checked = await verifyRegistryItemAgainstVersions(
        this.#ports.crypto,
        manifest,
        signed.spki,
        signedVersions,
        item,
      );
      if (!checked.ok) throw new ItemNotVerifiedError(checked.reason);
      if (item.itemVersion !== version) throw new ItemNotVerifiedError(ITEM_NOT_THE_LISTED_ONE);
      return { item, manifest, signedManifest: signed, signedVersions, expectedDigest: checked.value.digest };
    });
    return attempt.kind === 'failed' && attempt.problem.kind === 'unreachable'
      ? this.#needsPublisher(subscription)
      : attempt;
  }

  #needsPublisher<T>(subscription: MemberSubscription): Attempt<T> {
    return {
      kind: 'failed',
      problem: {
        kind: 'unreachable',
        sentence: `Needs ${revealHidden(subscription.ownLabel)}. Older versions are not saved on this browser.`,
      },
    };
  }

  /** Asks the publisher once more with the key this browser kept; if it answers, the refused mark comes off. */
  async tryAgain(subscription: MemberSubscription): Promise<Attempt<void>> {
    const attempt = await this.#attempt(subscription, async client => {
      const me = await readMe(client);
      if (
        me.daemonId !== subscription.daemonId ||
        me.memberId !== subscription.memberId ||
        me.keyId !== subscription.keyId
      )
        throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
      await this.#rememberGrants(subscription, me);
    });
    // A locked answer means the publisher accepted the key and wants the passkey: the key is fine.
    const accepted = attempt.kind === 'ok' || (attempt.kind === 'failed' && attempt.problem.kind === 'locked');
    if (!accepted) return attempt;
    await this.#ports.keys.clearRefused(subscription.daemonId);
    return { kind: 'ok', value: undefined };
  }

  /** Leaves the publisher. The answer is a 200; this browser's key and record are then the person's to drop. */
  async leave(subscription: MemberSubscription): Promise<Attempt<void>> {
    const attempt = await this.#attempt(subscription, async client => await leavePublisher(client));
    if (attempt.kind === 'ok') await this.forget(subscription.daemonId);
    return attempt;
  }

  /** The person's own tap: the key and the record go. */
  async forget(daemonId: string): Promise<void> {
    this.#dropClient(daemonId);
    await this.#ports.keys.forget(daemonId);
    await this.#ports.savedCopies?.remove(daemonId);
  }

  async rename(daemonId: string, ownLabel: string): Promise<boolean> {
    return await this.#ports.keys.rename(daemonId, ownLabel);
  }

  closeAll(): void {
    for (const daemonId of [...this.#clients.keys()]) this.#dropClient(daemonId);
  }

  #dropClient(daemonId: string): void {
    const held = this.#clients.get(daemonId);
    this.#clients.delete(daemonId);
    void held?.then(
      client => client.close(),
      () => undefined,
    );
  }

  #clientFor(subscription: MemberSubscription): Promise<MemberClient> {
    const held = this.#clients.get(subscription.daemonId);
    if (held !== undefined) return held;
    const opened = this.#ports.openClient(subscription);
    this.#clients.set(subscription.daemonId, opened);
    return opened;
  }

  async #viewRegistry(
    client: MemberClient,
    subscription: MemberSubscription,
    listed: SharedMe['registries'][number],
  ): Promise<SharedRegistryView> {
    const base = { registryId: listed.registryId, name: listed.name, revision: listed.revision };
    let signed: SignedRegistryManifest;
    try {
      signed = await readSharedManifest(client, listed.registryId);
    } catch (error) {
      if (error instanceof DaemonCallError && error.carrier !== true && error.code === 'registry_unknown')
        await this.#ports.savedCopies?.remove(subscription.daemonId, listed.registryId);
      throw error;
    }
    const verified = await verifySignedRegistryManifest(this.#ports.crypto, signed);
    const trusted =
      verified.ok &&
      verified.value.publisher === subscription.daemonId &&
      verified.value.registryId === listed.registryId;
    if (!trusted || !verified.ok) return { ...base, problem: NOT_SHOWN_SENTENCE };
    if (!(await this.#membership(subscription))) throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
    if (!(await this.#copyAllowed(subscription, listed.registryId)))
      throw new ItemNotVerifiedError('The publisher no longer shares this registry with you.');
    const saved = await this.#ports.savedCopies?.remember(subscription.daemonId, signed);
    if (!(await this.#membership(subscription))) throw new ItemNotVerifiedError(NOT_SHOWN_SENTENCE);
    if (!(await this.#copyAllowed(subscription, listed.registryId)))
      throw new ItemNotVerifiedError('The publisher no longer shares this registry with you.');
    if (saved?.kind === 'older')
      return {
        ...base,
        problem: olderCopySentence(subscription.ownLabel),
        ...(saved.copy === undefined ? {} : { saved: saved.copy }),
      };
    return {
      ...base,
      revision: verified.value.revision,
      signed,
      manifest: verified.value,
      ...(saved?.copy === undefined ? {} : { saved: saved.copy }),
      ...(saved?.notice === undefined ? {} : { notice: saved.notice }),
    };
  }

  /** Runs one call; a refused key is marked (never deleted) and said apart from every other failure. */
  async #attempt<T>(
    subscription: MemberSubscription,
    action: (client: MemberClient) => Promise<T>,
  ): Promise<Attempt<T>> {
    try {
      return { kind: 'ok', value: await action(await this.#clientFor(subscription)) };
    } catch (error) {
      if (isKeyRefused(error)) {
        this.#dropClient(subscription.daemonId);
        const current = await this.#ports.keys.load(subscription.daemonId);
        // An in-flight answer for an old key must not refuse a newly joined membership.
        if (current !== undefined && current.keyId !== subscription.keyId) return { kind: 'refused' };
        const refusedAt =
          current?.status === 'refused'
            ? (current.refusedAt ?? this.#ports.now().toISOString())
            : this.#ports.now().toISOString();
        await this.#ports.keys.markRefused(subscription.daemonId, refusedAt);
        if (error.proved || refusedCopyExpired({ ...subscription, status: 'refused', refusedAt }, this.#ports.now()))
          await this.#ports.savedCopies?.remove(subscription.daemonId);
        return { kind: 'refused' };
      }
      if (error instanceof ItemNotVerifiedError) {
        return { kind: 'failed', problem: { kind: 'gone', sentence: error.message } };
      }
      return { kind: 'failed', problem: problemFor(error, this.#ports.origin) };
    }
  }
}
