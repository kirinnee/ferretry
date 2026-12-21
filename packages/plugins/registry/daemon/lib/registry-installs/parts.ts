import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { canonicalJson } from '@ferretry/std';
import { RegistryItemRefusal } from '../../../contract/items/index.ts';
import type { RegistryPart } from '../../../contract/items/package.ts';
import {
  RegistryPartPreviewSchema,
  RegistryPartReceiptSchema,
  type RegistryPartPreview,
  type RegistryPartProvider,
  type RegistryPartReceipt,
  type RegistryPreparedPart,
  type RegistryPreparedRemoval,
} from '../../../contract/items/parts.ts';
import type {
  RegistryInstallTarget,
  RegistryProvenance,
  RegistrySecretBindings,
} from '../../../contract/wire/registry-install.ts';

interface PlannedPart {
  readonly part: RegistryPart;
  readonly provider: RegistryPartProvider;
  readonly view: RegistryPartPreview;
}

export interface RegistryPartsPlan {
  readonly replaceEdited?: true;
  readonly target: RegistryInstallTarget;
  readonly parts: readonly PlannedPart[];
  readonly previous: readonly RegistryPartReceipt[];
}

const refuse = (message: string): never => {
  throw new RegistryItemRefusal('registry_install_conflict', message);
};

const same = (left: unknown, right: unknown): boolean => {
  const a = canonicalJson(left);
  const b = canonicalJson(right);
  return a.ok && b.ok && a.text === b.text;
};

/** Owns the transaction order. Providers own payload validation and destination compare-and-swap writes. */
export class RegistryPartInstalls {
  constructor(private readonly resolve: (kind: string) => RegistryPartProvider | undefined) {}

  async removed(receipts: readonly RegistryPartReceipt[]): Promise<boolean> {
    for (const receipt of receipts)
      if ((await this.resolve(receipt.part.kind)?.status?.(receipt)) === 'removed') return true;
    return false;
  }

  /** Parks (`reason`) or releases what a receipt installed. `false` when its provider has nothing to stop. */
  async hold(receipt: RegistryPartReceipt, reason: string | undefined): Promise<boolean> {
    const provider = this.resolve(receipt.part.kind);
    if (provider?.hold === undefined) return false;
    await provider.hold(receipt, reason);
    return true;
  }

  #provider(kind: string): RegistryPartProvider {
    const provider = this.resolve(kind);
    if (provider === undefined || provider.kind !== kind)
      throw new RegistryItemRefusal(
        'registry_kind_unavailable',
        `The ${kind} item provider is unavailable. Nothing was written.`,
      );
    return provider;
  }

  async preview(
    parts: readonly RegistryPart[],
    target: RegistryInstallTarget,
    previous: readonly RegistryPartReceipt[] = [],
    replaceEdited?: true,
  ): Promise<RegistryPartsPlan> {
    const planned: PlannedPart[] = [];
    const destinations = new Set<string>();
    const ids = new Set<string>();
    for (const part of parts) {
      if (ids.has(part.id)) refuse('Two parts have the same id. Nothing was written.');
      ids.add(part.id);
      const prior = previous.find(receipt => receipt.part.id === part.id);
      if (prior !== undefined && (prior.part.kind !== part.kind || !same(prior.target, target)))
        refuse('A part changed its provider or target. Remove the earlier install first.');
      const provider = this.#provider(part.kind);
      const prepared = await provider.prepare({
        part,
        target,
        previous: prior,
        ...(replaceEdited === true ? { replaceEdited } : {}),
      });
      const view = RegistryPartPreviewSchema.parse(prepared.view);
      if (destinations.has(view.destination)) refuse('Two parts write the same destination. Nothing was written.');
      destinations.add(view.destination);
      planned.push({ part, provider, view });
    }
    // Check removals before offering a review too: an unavailable kind cannot leave half an update behind.
    for (const receipt of previous.filter(receipt => !ids.has(receipt.part.id)))
      await this.#provider(receipt.part.kind).prepareRemove(receipt);
    return { parts: planned, target, previous, ...(replaceEdited === true ? { replaceEdited } : {}) };
  }

  async install<T>(
    plan: RegistryPartsPlan,
    bindings: RegistrySecretBindings,
    provenance: RegistryProvenance,
    governance: CallerGovernance | undefined,
    persist: (receipts: readonly RegistryPartReceipt[]) => Promise<T>,
    publicDoor = false,
  ): Promise<T> {
    const prepared: { part: RegistryPart; operation: RegistryPreparedPart }[] = [];
    // Re-resolve every provider and re-read every destination before the FIRST write.
    for (const entry of plan.parts) {
      const provider = this.#provider(entry.part.kind);
      if (provider !== entry.provider) refuse('An item provider changed after review. Preview the item again.');
      const operation = await provider.prepare({
        part: entry.part,
        target: plan.target,
        previous: plan.previous.find(receipt => receipt.part.id === entry.part.id),
        ...(plan.replaceEdited === true ? { replaceEdited: true } : {}),
      });
      if (publicDoor && operation.view.trustedSourceOnly === true)
        throw new RegistryItemRefusal(
          'registry_not_installable',
          'This part requires a trusted source; install it from a registry you joined.',
        );
      if (!same(RegistryPartPreviewSchema.parse(operation.view), entry.view))
        refuse('A part changed after review. Preview the item again. Nothing was written.');
      prepared.push({ part: entry.part, operation });
    }
    const removed = plan.previous.filter(receipt => !plan.parts.some(entry => entry.part.id === receipt.part.id));
    const removals = await this.#removals(removed);
    const result = await this.#transaction(async register => {
      for (const removal of removals) {
        register(removal);
        await removal.apply();
      }
      const receipts: RegistryPartReceipt[] = [];
      for (const entry of prepared) {
        register(entry.operation);
        const state = await entry.operation.apply({ bindings, provenance, governance });
        receipts.push(RegistryPartReceiptSchema.parse({ part: entry.part, target: plan.target, state }));
      }
      return await persist(receipts);
    });
    await this.#committed(removals);
    return result;
  }

  async remove<T>(receipts: readonly RegistryPartReceipt[], persist: () => Promise<T>): Promise<T> {
    const removals = await this.#removals(receipts);
    const result = await this.#transaction(async register => {
      for (const removal of removals) {
        register(removal);
        await removal.apply();
      }
      return await persist();
    });
    await this.#committed(removals);
    return result;
  }

  /** The record is written: each removal may now drop what a rollback needed. One that cannot never undoes the removal. */
  async #committed(removals: readonly RegistryPreparedRemoval[]): Promise<void> {
    for (const removal of removals) await removal.committed?.().catch(() => undefined);
  }

  async #removals(receipts: readonly RegistryPartReceipt[]): Promise<readonly RegistryPreparedRemoval[]> {
    const result: RegistryPreparedRemoval[] = [];
    for (const receipt of receipts) result.push(await this.#provider(receipt.part.kind).prepareRemove(receipt));
    return result;
  }

  async #transaction<T>(
    work: (register: (operation: { rollback(): Promise<void> }) => void) => Promise<T>,
  ): Promise<T> {
    const touched: { rollback(): Promise<void> }[] = [];
    try {
      return await work(operation => touched.push(operation));
    } catch (error) {
      const failures: unknown[] = [];
      for (const operation of touched.toReversed()) {
        try {
          await operation.rollback();
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
      }
      if (failures.length > 0)
        throw new AggregateError([error, ...failures], 'Item install failed and some parts could not be restored.');
      throw error;
    }
  }
}
