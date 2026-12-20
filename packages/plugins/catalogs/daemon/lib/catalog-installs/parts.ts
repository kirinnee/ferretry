import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { canonicalJson } from '@ferretry/std';
import { CatalogItemRefusal } from '../../../contract/items/index.ts';
import type { CatalogPart } from '../../../contract/items/package.ts';
import {
  CatalogPartPreviewSchema,
  CatalogPartReceiptSchema,
  type CatalogPartPreview,
  type CatalogPartProvider,
  type CatalogPartReceipt,
  type CatalogPreparedPart,
  type CatalogPreparedRemoval,
} from '../../../contract/items/parts.ts';
import type {
  CatalogInstallTarget,
  CatalogProvenance,
  CatalogSecretBindings,
} from '../../../contract/wire/catalog-install.ts';

interface PlannedPart {
  readonly part: CatalogPart;
  readonly provider: CatalogPartProvider;
  readonly view: CatalogPartPreview;
}

export interface CatalogPartsPlan {
  readonly target: CatalogInstallTarget;
  readonly parts: readonly PlannedPart[];
  readonly previous: readonly CatalogPartReceipt[];
}

const refuse = (message: string): never => {
  throw new CatalogItemRefusal('catalog_install_conflict', message);
};

const same = (left: unknown, right: unknown): boolean => {
  const a = canonicalJson(left);
  const b = canonicalJson(right);
  return a.ok && b.ok && a.text === b.text;
};

/** Owns the transaction order. Providers own payload validation and destination compare-and-swap writes. */
export class CatalogPartInstalls {
  constructor(private readonly resolve: (kind: string) => CatalogPartProvider | undefined) {}

  #provider(kind: string): CatalogPartProvider {
    const provider = this.resolve(kind);
    if (provider === undefined || provider.kind !== kind)
      throw new CatalogItemRefusal(
        'catalog_kind_unavailable',
        `The ${kind} item provider is unavailable. Nothing was written.`,
      );
    return provider;
  }

  async preview(
    parts: readonly CatalogPart[],
    target: CatalogInstallTarget,
    previous: readonly CatalogPartReceipt[] = [],
  ): Promise<CatalogPartsPlan> {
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
      const prepared = await provider.prepare({ part, target, previous: prior });
      const view = CatalogPartPreviewSchema.parse(prepared.view);
      if (destinations.has(view.destination)) refuse('Two parts write the same destination. Nothing was written.');
      destinations.add(view.destination);
      planned.push({ part, provider, view });
    }
    // Check removals before offering a review too: an unavailable kind cannot leave half an update behind.
    for (const receipt of previous.filter(receipt => !ids.has(receipt.part.id)))
      await this.#provider(receipt.part.kind).prepareRemove(receipt);
    return { parts: planned, target, previous };
  }

  async install<T>(
    plan: CatalogPartsPlan,
    bindings: CatalogSecretBindings,
    provenance: CatalogProvenance,
    governance: CallerGovernance | undefined,
    persist: (receipts: readonly CatalogPartReceipt[]) => Promise<T>,
  ): Promise<T> {
    const prepared: { part: CatalogPart; operation: CatalogPreparedPart }[] = [];
    // Re-resolve every provider and re-read every destination before the FIRST write.
    for (const entry of plan.parts) {
      const provider = this.#provider(entry.part.kind);
      if (provider !== entry.provider) refuse('An item provider changed after review. Preview the item again.');
      const operation = await provider.prepare({
        part: entry.part,
        target: plan.target,
        previous: plan.previous.find(receipt => receipt.part.id === entry.part.id),
      });
      if (!same(CatalogPartPreviewSchema.parse(operation.view), entry.view))
        refuse('A part changed after review. Preview the item again. Nothing was written.');
      prepared.push({ part: entry.part, operation });
    }
    const removed = plan.previous.filter(receipt => !plan.parts.some(entry => entry.part.id === receipt.part.id));
    const removals = await this.#removals(removed);
    return await this.#transaction(async register => {
      for (const removal of removals) {
        register(removal);
        await removal.apply();
      }
      const receipts: CatalogPartReceipt[] = [];
      for (const entry of prepared) {
        register(entry.operation);
        const state = await entry.operation.apply({ bindings, provenance, governance });
        receipts.push(CatalogPartReceiptSchema.parse({ part: entry.part, target: plan.target, state }));
      }
      return await persist(receipts);
    });
  }

  async remove<T>(receipts: readonly CatalogPartReceipt[], persist: () => Promise<T>): Promise<T> {
    const removals = await this.#removals(receipts);
    return await this.#transaction(async register => {
      for (const removal of removals) {
        register(removal);
        await removal.apply();
      }
      return await persist();
    });
  }

  async #removals(receipts: readonly CatalogPartReceipt[]): Promise<readonly CatalogPreparedRemoval[]> {
    const result: CatalogPreparedRemoval[] = [];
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
