/** Signed lists in a small index; opened items in separate records, bounded and verified on every read. */
import { z } from 'zod';
import type { RelayCrypto } from '@ferretry/app';
import {
  revealHidden,
  SharedRegistryItemSchema,
  SignedRegistryManifestSchema,
  type SharedRegistryItem,
  type SignedRegistryManifest,
} from '../../contract/wire/index.ts';
import { verifyRegistryItem, verifySignedRegistryManifest } from './registry-signature.ts';
import type { SavedCopyDatabase } from './saved-copy-db.ts';

export const COPY_DAMAGED = 'A saved copy was incomplete or changed, so it was removed.';
export const COPY_UNAVAILABLE =
  'This browser could not keep a saved copy; you can still use the publisher while it is online.';
export const COPY_FULL = 'This browser has no room for this item, so it was not saved.';
export const COPY_LIST_FULL = 'This browser has no room for this registry list, so it was not saved.';
export const olderCopySentence = (publisherLabel: string): string =>
  `${revealHidden(publisherLabel)} now shows an older list than the one you saved. Remove the saved copy to use it.`;
export const COPY_PRIVACY = 'Anyone who can open Ferretry on this device can read it.';
export const COPY_REMOVE_NOTE =
  'This removes the saved list, items and revision history from this browser; installed items stay.';

const Stamp = z.iso.datetime();
const ItemIndex = z.strictObject({
  key: z.string(),
  itemId: z.string(),
  version: z.number().int().positive(),
  digest: z.string(),
  size: z.number().int().nonnegative(),
  openedAt: Stamp,
});
const CopyIndex = z.strictObject({
  signed: SignedRegistryManifestSchema,
  checkedAt: Stamp,
  savedAt: Stamp,
  items: z.array(ItemIndex),
});
const Index = z.strictObject({ version: z.number().int().nonnegative(), copies: z.array(CopyIndex) });
type Library = z.infer<typeof Index>;
type Copy = z.infer<typeof CopyIndex>;
export interface SavedCopy {
  readonly signed: SignedRegistryManifest;
  readonly checkedAt: string;
  readonly savedAt: string;
  readonly size: number;
  readonly itemIds: readonly string[];
}
export interface CopyResult<T> {
  readonly value: T;
  readonly notice?: string;
}
export interface Remembered {
  readonly kind: 'saved' | 'older' | 'unavailable';
  readonly copy?: SavedCopy;
  readonly notice?: string;
}
const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
const bodyKey = (signed: SignedRegistryManifest, item: SharedRegistryItem, digest: string): string =>
  JSON.stringify([signed.manifest.publisher, signed.manifest.registryId, item.itemId, item.itemVersion, digest]);
const same = (copy: Copy, publisher: string, registryId: string): boolean =>
  copy.signed.manifest.publisher === publisher && copy.signed.manifest.registryId === registryId;
const size = (copy: Copy): number => bytes(copy) + copy.items.reduce((total, item) => total + item.size, 0);
const summary = (copy: Copy): SavedCopy => ({
  signed: copy.signed,
  checkedAt: copy.checkedAt,
  savedAt: copy.savedAt,
  size: size(copy),
  itemIds: copy.items.map(item => item.itemId),
});

export class SavedCopies {
  /** Open item bodies in THIS document are protected until their sheet is closed. */
  readonly #opened = new Set<string>();
  constructor(
    private readonly database: SavedCopyDatabase,
    private readonly crypto: RelayCrypto,
    private readonly now: () => Date,
    private readonly limits = { total: 50 * 1024 * 1024, registry: 20 * 1024 * 1024 },
  ) {}

  async #read(): Promise<{ index: Library; dropped: string[]; damaged: boolean }> {
    const raw = await this.database.index();
    if (raw === undefined) return { index: { version: 0, copies: [] }, dropped: [], damaged: false };
    const parsed = Index.safeParse(raw);
    if (!parsed.success) {
      const version =
        typeof raw === 'object' &&
        raw !== null &&
        'version' in raw &&
        typeof raw.version === 'number' &&
        Number.isSafeInteger(raw.version) &&
        raw.version >= 0
          ? raw.version
          : -1;
      return { index: { version, copies: [] }, dropped: [], damaged: true };
    }
    const copies: Copy[] = [];
    const dropped: string[] = [];
    const seen = new Set<string>();
    for (const copy of parsed.data.copies) {
      const checked = await verifySignedRegistryManifest(this.crypto, copy.signed);
      const identity = JSON.stringify([copy.signed.manifest.publisher, copy.signed.manifest.registryId]);
      const entries = copy.signed.manifest.items;
      const itemsValid = copy.items.every(item =>
        entries.some(
          entry =>
            entry.itemId === item.itemId &&
            entry.version === item.version &&
            entry.digest === item.digest &&
            entry.size === item.size &&
            item.key ===
              JSON.stringify([
                copy.signed.manifest.publisher,
                copy.signed.manifest.registryId,
                item.itemId,
                item.version,
                item.digest,
              ]),
        ),
      );
      if (
        !checked.ok ||
        !itemsValid ||
        seen.has(identity) ||
        new Set(copy.items.map(item => item.key)).size !== copy.items.length
      ) {
        dropped.push(...copy.items.map(item => item.key));
      } else {
        seen.add(identity);
        copies.push(copy);
      }
    }
    return { index: { ...parsed.data, copies }, dropped, damaged: copies.length !== parsed.data.copies.length };
  }

  async #change<T>(
    action: (index: Library) => { value: T; puts?: ReadonlyMap<string, unknown>; remove?: readonly string[] },
  ): Promise<CopyResult<T>> {
    for (let retry = 0; retry < 8; retry += 1) {
      const read = await this.#read();
      const changed = action(read.index);
      const committed = await this.database.commit(
        read.index.version,
        { ...read.index, version: read.index.version + 1 },
        changed.puts ?? new Map(),
        [...read.dropped, ...(changed.remove ?? [])],
      );
      if (committed) return { value: changed.value, ...(read.damaged ? { notice: COPY_DAMAGED } : {}) };
    }
    throw new Error(COPY_UNAVAILABLE);
  }

  async list(publisher: string): Promise<CopyResult<readonly SavedCopy[]>> {
    try {
      const result = await this.#change(index => ({
        value: index.copies.filter(copy => copy.signed.manifest.publisher === publisher).map(summary),
      }));
      await this.database.sweep(new Set());
      return result;
    } catch (error) {
      return {
        value: [],
        notice: error instanceof Error && error.message === COPY_DAMAGED ? COPY_DAMAGED : COPY_UNAVAILABLE,
      };
    }
  }

  async remember(publisher: string, signed: SignedRegistryManifest, item?: SharedRegistryItem): Promise<Remembered> {
    try {
      const parsed = SignedRegistryManifestSchema.parse(signed);
      const verified = await verifySignedRegistryManifest(this.crypto, parsed);
      if (!verified.ok || verified.value.publisher !== publisher) return { kind: 'unavailable', notice: COPY_DAMAGED };
      const checkedItem = item === undefined ? undefined : SharedRegistryItemSchema.parse(item);
      const verifiedItem =
        checkedItem === undefined ? undefined : await verifyRegistryItem(this.crypto, verified.value, checkedItem);
      if (verifiedItem !== undefined && !verifiedItem.ok) return { kind: 'unavailable', notice: COPY_DAMAGED };
      const at = this.now().toISOString();
      const result = await this.#change<Remembered>(index => {
        const old = index.copies.find(copy => same(copy, publisher, signed.manifest.registryId));
        if (old !== undefined && old.signed.manifest.revision > parsed.manifest.revision)
          return {
            value: { kind: 'older', copy: summary(old), notice: olderCopySentence(parsed.manifest.publisherName) },
          };
        const next: Copy = {
          signed: parsed,
          checkedAt: at,
          savedAt: old?.signed.manifest.revision === parsed.manifest.revision ? old.savedAt : at,
          items:
            old?.items.filter(held =>
              parsed.manifest.items.some(
                entry => entry.itemId === held.itemId && entry.version === held.version && entry.digest === held.digest,
              ),
            ) ?? [],
        };
        const remove =
          old?.items.filter(held => !next.items.some(item => item.key === held.key)).map(item => item.key) ?? [];
        const puts = new Map<string, unknown>();
        let notice: string | undefined;
        if (checkedItem !== undefined && verifiedItem?.ok) {
          const entry = verifiedItem.value;
          const key = bodyKey(parsed, checkedItem, entry.digest);
          if (entry.size + bytes(parsed) > this.limits.registry || entry.size + bytes(parsed) > this.limits.total)
            notice = COPY_FULL;
          else {
            next.items = [
              ...next.items.filter(item => item.key !== key),
              {
                key,
                itemId: entry.itemId,
                version: entry.version,
                digest: entry.digest,
                size: entry.size,
                openedAt: at,
              },
            ];
            puts.set(key, checkedItem);
          }
        }
        const copies = index.copies
          .filter(copy => !same(copy, publisher, parsed.manifest.registryId))
          .map(copy => ({ ...copy, items: [...copy.items] }));
        copies.push(next);
        const candidates = copies
          .flatMap(copy => copy.items.map(item => ({ copy, item })))
          .filter(({ item }) => !this.#opened.has(item.key) && !puts.has(item.key))
          .sort((a, b) => a.item.openedAt.localeCompare(b.item.openedAt));
        const total = (): number =>
          bytes({ ...index, copies }) +
          copies.reduce((sum, copy) => sum + copy.items.reduce((sum, item) => sum + item.size, 0), 0);
        for (const { copy, item } of candidates) {
          if (total() <= this.limits.total && size(next) <= this.limits.registry) break;
          if (total() <= this.limits.total && copy !== next) continue;
          copy.items = copy.items.filter(one => one.key !== item.key);
          remove.push(item.key);
        }
        if (total() > this.limits.total || size(next) > this.limits.registry)
          return { value: { kind: 'unavailable', notice: checkedItem === undefined ? COPY_LIST_FULL : COPY_FULL } };
        index.copies = copies;
        return {
          value: { kind: 'saved', copy: summary(next), ...(notice === undefined ? {} : { notice }) },
          puts,
          remove,
        };
      });
      if (
        checkedItem !== undefined &&
        verifiedItem?.ok &&
        result.value.kind === 'saved' &&
        result.value.copy?.itemIds.includes(checkedItem.itemId)
      )
        this.#opened.add(bodyKey(parsed, checkedItem, verifiedItem.value.digest));
      return { ...result.value, ...(result.notice === undefined ? {} : { notice: result.notice }) };
    } catch {
      return { kind: 'unavailable', notice: COPY_UNAVAILABLE };
    }
  }

  async item(
    publisher: string,
    registryId: string,
    itemId: string,
  ): Promise<CopyResult<{ readonly signed: SignedRegistryManifest; readonly item: SharedRegistryItem } | undefined>> {
    try {
      const read = await this.#change(index => ({
        value: index.copies.find(copy => same(copy, publisher, registryId)),
      }));
      const copy = read.value;
      const held = copy?.items.find(item => item.itemId === itemId);
      if (copy === undefined || held === undefined)
        return { value: undefined, ...(read.notice === undefined ? {} : { notice: read.notice }) };
      const body = SharedRegistryItemSchema.safeParse(await this.database.body(held.key));
      const verified = body.success
        ? await verifyRegistryItem(this.crypto, copy.signed.manifest, body.data)
        : undefined;
      if (!body.success || !verified?.ok || body.data.itemId !== itemId) {
        await this.#change(index => {
          const found = index.copies.find(copy => same(copy, publisher, registryId));
          if (found !== undefined) found.items = found.items.filter(item => item.key !== held.key);
          return { value: undefined, remove: [held.key] };
        });
        return { value: undefined, notice: COPY_DAMAGED };
      }
      this.#opened.add(held.key);
      const updated = await this.#change(index => {
        const current = index.copies.find(copy => same(copy, publisher, registryId));
        const entry = current?.items.find(item => item.key === held.key);
        if (entry !== undefined) entry.openedAt = this.now().toISOString();
        return { value: entry !== undefined && current?.signed.manifest.revision === copy.signed.manifest.revision };
      });
      if (!updated.value) return { value: undefined };
      return { value: { signed: copy.signed, item: body.data } };
    } catch {
      return { value: undefined, notice: COPY_UNAVAILABLE };
    }
  }

  closeItem(publisher: string, registryId: string, itemId: string): void {
    for (const key of this.#opened) {
      const [owner, registry, item] = JSON.parse(key) as string[];
      if (owner === publisher && registry === registryId && item === itemId) this.#opened.delete(key);
    }
  }

  /** Membership loss, user removal and missing subscriptions all remove bodies and their signed watermark. */
  async remove(publisher: string, registryId?: string): Promise<string | undefined> {
    return await this.prune(
      copy =>
        copy.signed.manifest.publisher !== publisher ||
        (registryId !== undefined && copy.signed.manifest.registryId !== registryId),
    );
  }

  async retain(publisher: string, registryIds: readonly string[]): Promise<string | undefined> {
    return await this.prune(
      copy => copy.signed.manifest.publisher !== publisher || registryIds.includes(copy.signed.manifest.registryId),
    );
  }

  async retainPublishers(publishers: readonly string[]): Promise<string | undefined> {
    return await this.prune(copy => publishers.includes(copy.signed.manifest.publisher));
  }

  private async prune(keep: (copy: Copy) => boolean): Promise<string | undefined> {
    try {
      const result = await this.#change(index => {
        const removed = index.copies.filter(copy => !keep(copy));
        index.copies = index.copies.filter(keep);
        return { value: undefined, remove: removed.flatMap(copy => copy.items.map(item => item.key)) };
      });
      await this.database.sweep(new Set());
      return result.notice;
    } catch {
      return COPY_UNAVAILABLE;
    }
  }
}
