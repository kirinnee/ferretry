/**
 * PULLED ITEMS (docs/registry.md § Pulled items). Two small jobs, both about what is ALREADY on this machine:
 *
 * - take a publisher's signed list, check its signature here, and mark the installs of items it withdrew;
 * - block or unblock a publisher's code plugins.
 *
 * Either one then settles which code plugins are parked and why (`reconcile`): a plugin from a withdrawn item or a blocked
 * publisher is held by its own provider, and released when neither is true any more. Nothing here removes a file; removing
 * is the ordinary uninstall.
 */
import type {
  RegistryBlockRequest,
  RegistryBlockedPublisher,
  RegistryInstall,
  RegistryProvenance,
  RegistryPulls,
  RegistryReviewItem,
  RegistryWithdrawalAnswer,
  SignedRegistryManifest,
} from '../boundary.ts';
import { REGISTRY_BLOCKED_MAX } from '../boundary.ts';
import { RegistryInstallRefusalError } from '../registry-installs/ports.ts';
import type { RegistryInstallRecord, RegistryInstallStore } from '../registry-installs/store.ts';
import type { RegistryPartInstalls } from '../registry-installs/parts.ts';
import { type RelayCrypto, verifySignedRegistryManifest } from '../relay-wire/index.ts';
import { revisionFloor } from './decision.ts';
import { blockedReason, type RegistryPullsState, type RegistryPullsStore, WITHDRAWN_REASON } from './state.ts';

export interface RegistryPullsDeps {
  readonly crypto: RelayCrypto;
  readonly installs: Pick<RegistryInstallStore, 'read'>;
  readonly store: RegistryPullsStore;
  readonly parts: Pick<RegistryPartInstalls, 'hold' | 'removed'>;
  /**
   * Takes this service's turn in the ONE queue installs and removals also wait in, so a block or a withdrawal that succeeds
   * covers every install that was in flight: it waits for the write, then parks what landed.
   */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  readonly now: () => number;
}

/** What a settling pass did: plugins parked now, and plugins it could not park or release (retried at boot and next pass). */
export interface RegistrySettled {
  readonly parked: number;
  readonly incomplete: number;
}

/** Whether this install came from an item its publisher withdrew. */
function isWithdrawn(state: RegistryPullsState, provenance: RegistryProvenance): boolean {
  return (
    provenance.source === 'registry' &&
    state.withdrawn.some(
      line =>
        line.publisher === provenance.publisher &&
        line.registryId === provenance.registryId &&
        line.itemId === provenance.itemId,
    )
  );
}

/** An item that brings a code plugin: the plugin kind, or a tool with a plugin among its parts. */
export const carriesCode = (item: RegistryReviewItem): boolean =>
  item.kind === 'plugin' || (item.kind === 'tool' && item.package.parts.some(part => part.kind === 'plugin'));

/** `install` with its withdrawn flag, for `GET /v1/registry-installs`. */
export const withWithdrawn = (install: RegistryInstall, state: RegistryPullsState): RegistryInstall =>
  isWithdrawn(state, install.provenance) ? { ...install, withdrawn: true } : install;

const refuse = (code: RegistryInstallRefusalError['code'], message: string): never => {
  throw new RegistryInstallRefusalError(code, message);
};

export class PulledItems {
  constructor(private readonly deps: RegistryPullsDeps) {}

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    return this.deps.exclusive(work);
  }

  /**
   * Parks and releases every code plugin as the durable record says it should be. It is what finishes an earlier pass that
   * could not park everything, so the daemon runs it at boot and every report, block and unblock runs it again.
   */
  settle(): Promise<RegistrySettled> {
    return this.#inTurn(
      async () => await this.#reconcile((await this.deps.installs.read()).installs, await this.deps.store.read()),
    );
  }

  /** `GET /v1/registry-pulls`. */
  async list(): Promise<RegistryPulls> {
    return { blocked: blockedList(await this.deps.store.read()) };
  }

  /**
   * `POST /v1/registry-pulls/withdrawn`: a publisher's signed list, as a paired device read it. The signature is checked
   * HERE, and only a registry this machine already installed from (pinned to that publisher) counts, so a list from anyone
   * else changes nothing. An older revision than the newest taken changes nothing either.
   */
  report(signed: SignedRegistryManifest): Promise<RegistryWithdrawalAnswer> {
    return this.#inTurn(async () => {
      const verified = await verifySignedRegistryManifest(this.deps.crypto, signed);
      if (!verified.ok) return refuse('registry_signature_invalid', verified.reason);
      const manifest = verified.value;
      const installState = await this.deps.installs.read();
      const pinned = installState.pins[manifest.registryId];
      if (pinned !== manifest.publisher)
        return pinned === undefined
          ? { withdrawn: [], parked: 0, incomplete: 0 }
          : refuse(
              'registry_publisher_changed',
              `${manifest.name} came from a different machine than the one that signed this list. Nothing was changed.`,
            );
      const state = await this.deps.store.read();
      const seen = revisionFloor(installState, state, manifest.registryId);
      const from = (record: RegistryInstallRecord) =>
        record.provenance.source === 'registry' &&
        record.provenance.publisher === manifest.publisher &&
        record.provenance.registryId === manifest.registryId;
      let current = state;
      if (seen === undefined || manifest.revision >= seen) {
        const held = new Set(
          installState.installs.filter(from).map(record => (record.provenance as { itemId: string }).itemId),
        );
        const taken = state.revisions[manifest.registryId];
        const strictlyNewer = taken === undefined || manifest.revision > taken;
        const listed = new Set(manifest.items.map(entry => entry.itemId));
        const withdrawnNow = new Set(manifest.withdrawn.map(entry => entry.itemId));
        const ours = (line: RegistryPullsState['withdrawn'][number]) =>
          line.publisher === manifest.publisher && line.registryId === manifest.registryId;
        // A withdrawal stays until a STRICTLY newer verified list names the item again; a list that merely omits it, or an
        // equal one, changes nothing about it.
        const kept = state.withdrawn.filter(
          line => !ours(line) || withdrawnNow.has(line.itemId) || !(strictlyNewer && listed.has(line.itemId)),
        );
        const known = new Set(kept.filter(ours).map(line => line.itemId));
        current = {
          ...state,
          revisions: { ...state.revisions, [manifest.registryId]: manifest.revision },
          withdrawn: [
            ...kept,
            ...manifest.withdrawn
              .filter(entry => held.has(entry.itemId) && !known.has(entry.itemId))
              .map(entry => ({
                publisher: manifest.publisher,
                registryId: manifest.registryId,
                itemId: entry.itemId,
                at: entry.at,
              })),
          ],
        };
        await this.deps.store.write(current);
      }
      const settled = await this.#reconcile(installState.installs, current);
      return {
        withdrawn: installState.installs
          .filter(from)
          .filter(record => isWithdrawn(current, record.provenance))
          .map(record => ({ installId: record.installId, itemId: (record.provenance as { itemId: string }).itemId })),
        ...settled,
      };
    });
  }

  /**
   * An install just committed from a verified list at `revision`. When this machine knew the item as withdrawn and that list
   * is strictly newer than the one that withdrew it, the list has explicitly listed the item again: record that decision
   * and release the hold. Runs inside the install's own turn, so it never waits for the queue.
   */
  async relisted(provenance: RegistryProvenance, revision: number): Promise<void> {
    if (provenance.source !== 'registry') return;
    const state = await this.deps.store.read();
    const taken = state.revisions[provenance.registryId];
    if (taken !== undefined && revision <= taken) return;
    const withdrawn = state.withdrawn.filter(
      line =>
        !(
          line.publisher === provenance.publisher &&
          line.registryId === provenance.registryId &&
          line.itemId === provenance.itemId
        ),
    );
    if (withdrawn.length === state.withdrawn.length) return;
    const next = { ...state, withdrawn };
    await this.deps.store.write(next);
    await this.#reconcile((await this.deps.installs.read()).installs, next);
  }

  /** `POST /v1/registry-pulls/blocked`: its code plugins stop at once and no new one installs. */
  block(request: RegistryBlockRequest): Promise<RegistryPulls> {
    return this.#inTurn(async () => {
      const state = await this.deps.store.read();
      const known = state.blocked[request.publisher];
      if (known === undefined && Object.keys(state.blocked).length >= REGISTRY_BLOCKED_MAX)
        return refuse(
          'registry_install_conflict',
          `You already block ${REGISTRY_BLOCKED_MAX} publishers. Unblock one first.`,
        );
      const next: RegistryPullsState = {
        ...state,
        blocked: {
          ...state.blocked,
          [request.publisher]: known ?? {
            name: request.name,
            at: new Date(this.deps.now()).toISOString() as RegistryBlockedPublisher['at'],
          },
        },
      };
      if (known === undefined) await this.deps.store.write(next);
      const installs = (await this.deps.installs.read()).installs;
      const settled = await this.#reconcile(installs, next);
      return { blocked: blockedList(next), changed: settled.parked, incomplete: settled.incomplete };
    });
  }

  /** `DELETE /v1/registry-pulls/blocked/:publisher`: reverses a block. Plugins withdrawn for another reason stay parked. */
  unblock(publisher: string): Promise<RegistryPulls> {
    return this.#inTurn(async () => {
      const state = await this.deps.store.read();
      const { [publisher]: _lifted, ...blocked } = state.blocked;
      const next: RegistryPullsState = { ...state, blocked };
      if (Object.hasOwn(state.blocked, publisher)) await this.deps.store.write(next);
      const installs = (await this.deps.installs.read()).installs;
      const settled = await this.#reconcile(installs, next);
      return { blocked: blockedList(next), changed: settled.parked, incomplete: settled.incomplete };
    });
  }

  /**
   * Parks every code plugin that is withdrawn or from a blocked publisher, with the reason, and releases the rest. A plugin
   * the person already removed is passed over. Answers how many plugins are parked now and how many could NOT be settled
   * (their provider failed to hold or release them): never silently, because a plugin that should be parked and is not
   * keeps running. The record already says what must be true, so the next pass and boot try those again.
   */
  async #reconcile(installs: readonly RegistryInstallRecord[], state: RegistryPullsState): Promise<RegistrySettled> {
    let parked = 0;
    let incomplete = 0;
    for (const record of installs) {
      const { provenance } = record;
      if (provenance.source === 'public') continue;
      const reason = isWithdrawn(state, provenance)
        ? WITHDRAWN_REASON
        : state.blocked[provenance.publisher] === undefined
          ? undefined
          : blockedReason(state.blocked[provenance.publisher]!.name);
      for (const receipt of record.parts ?? []) {
        if (receipt.part.kind !== 'plugin') continue;
        try {
          if (await this.deps.parts.removed([receipt])) continue;
          // A provider that cannot hold is not a success: nothing confirmed the plugin is parked (or released).
          if (!(await this.deps.parts.hold(receipt, reason))) incomplete += 1;
          else parked += reason === undefined ? 0 : 1;
        } catch {
          incomplete += 1;
        }
      }
    }
    return { parked, incomplete };
  }
}

function blockedList(state: RegistryPullsState): RegistryBlockedPublisher[] {
  return Object.entries(state.blocked)
    .map(([publisher, entry]) => ({ publisher, name: entry.name, at: entry.at }) as RegistryBlockedPublisher)
    .toSorted((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
}
