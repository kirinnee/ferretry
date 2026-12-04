/**
 * THE AGENDA'S OFFLINE COPY (D2): each machine's open items (`select-items.ts`), sealed on this device after a live
 * roll-up read lands and read back when the machine cannot be reached.
 *
 * Best effort and silent: a browser with no IndexedDB or no WebCrypto, a full disk or a row that will not open is an
 * empty copy, never an error on the Inbox. WIPE: the person's own unpair AND a `4403` (lead decision O2) delete a
 * machine's row and key (`wipe`); the answer outbox is not here and is never touched by this file.
 */

import { nextReadStamp } from '../../lib/read-stamp.ts';
import { RECORD_FORMAT } from '../../shell.ts';
import { newCopyKey, seal, unseal } from './copy-crypto.ts';
import { browserCopyStore, type CopyStore, MemoryCopyStore, sealedOf } from './copy-store.ts';
import { type CopiedItem, isCopiedItems } from './select-items.ts';

/** What a read of one machine's copy answers. */
export interface ReadCopy {
  readonly items: readonly CopiedItem[];
  /** Epoch milliseconds the copy was last written. */
  readonly savedAt: number;
}

export interface OfflineCopyOptions {
  readonly store: CopyStore;
  readonly now?: () => number;
  readonly crypto?: Crypto;
}

/** The additional data a machine's row is sealed under. */
const bindingOf = (daemonId: string): string => `agenda-offline\u0000${daemonId}`;

export class OfflineCopy {
  readonly #store: CopyStore;
  readonly #now: () => number;
  readonly #crypto: Crypto;
  /** Machines being wiped: a save that began before a wipe finishes into nothing (see {@link save}). */
  readonly #wipes = new Map<string, number>();
  /**
   * Machines that refused this device (`4403`), each with the stamp the refusal took (`read-stamp.ts`): a copy is saved
   * for it only from a roll-up read that STARTED after that stamp, which also lifts the refusal. The state lives here, not
   * in the Inbox's hook, so it holds while the Inbox is not mounted and across a re-pair.
   */
  readonly #refused = new Map<string, number>();
  /** Who hears a wipe (the Inbox's hook), so a copy it already holds in memory goes with the row. */
  readonly #listeners = new Set<(daemonId: string) => void>();
  /** Key creations in flight, so two saves at once seal under ONE key. */
  readonly #making = new Map<string, Promise<CryptoKey | undefined>>();

  constructor(options: OfflineCopyOptions) {
    this.#store = options.store;
    this.#now = options.now ?? Date.now;
    this.#crypto = options.crypto ?? globalThis.crypto;
  }

  #keyOf(daemonId: string, create: boolean): Promise<CryptoKey | undefined> {
    const making = this.#making.get(daemonId);
    if (making !== undefined) return making;
    const found = (async () => {
      const held = await this.#store.key(daemonId);
      if (held !== undefined || !create) return held;
      const made = await newCopyKey(this.#crypto.subtle);
      await this.#store.putKey(daemonId, made);
      return made;
    })();
    if (create) {
      this.#making.set(daemonId, found);
      const clear = (): void => void this.#making.delete(daemonId);
      found.then(clear, clear);
    }
    return found;
  }

  /**
   * Writes `items` as this machine's copy. An empty list is a copy too (the machine said nothing needs you). Never throws.
   * `began` is the stamp of the roll-up read the items came from: a refused machine is saved for only by a read that
   * began after the refusal. Answers whether the copy was written, so the caller never records a save that did not happen.
   */
  async save(daemonId: string, items: readonly CopiedItem[], began?: number): Promise<boolean> {
    const refusedAt = this.#refused.get(daemonId);
    if (refusedAt !== undefined) {
      if (began === undefined || began <= refusedAt) return false;
      this.#refused.delete(daemonId);
    }
    try {
      const epoch = this.#wipes.get(daemonId) ?? 0;
      const key = await this.#keyOf(daemonId, true);
      if (key === undefined) return false;
      const sealed = await seal(key, JSON.stringify(items), bindingOf(daemonId), this.#crypto);
      // A wipe landed while this was sealing: writing now would leave a row (and a key) the person deleted.
      if ((this.#wipes.get(daemonId) ?? 0) !== epoch) {
        await this.#store.wipe(daemonId);
        return false;
      }
      await this.#store.put({ format: RECORD_FORMAT, daemonId, savedAt: this.#now(), ...sealed });
      if ((this.#wipes.get(daemonId) ?? 0) === epoch) return true;
      await this.#store.wipe(daemonId);
      return false;
    } catch {
      // a copy that cannot be written is simply not there
      return false;
    }
  }

  /** This machine's copy, or `null` when there is none or it will not open. Never throws. */
  async read(daemonId: string): Promise<ReadCopy | null> {
    try {
      const key = await this.#keyOf(daemonId, false);
      if (key === undefined) return null;
      const row = await this.#store.row(daemonId);
      if (row === undefined) return null;
      const text = await unseal(key, sealedOf(row), bindingOf(daemonId), this.#crypto);
      if (text === null) return null;
      const items: unknown = JSON.parse(text);
      return isCopiedItems(items) ? { items, savedAt: row.savedAt } : null;
    } catch {
      return null;
    }
  }

  /** Calls `listener` with the machine whenever a copy is wiped; the returned function stops it. */
  onWipe(listener: (daemonId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /**
   * The machine refused this device (`4403`): its copy is wiped AND nothing is saved for it until a roll-up read that
   * began after this call lands ({@link save}). A read that completes in the same tick as the refusal began before it,
   * and would otherwise save a row straight after the wipe.
   */
  async refuse(daemonId: string): Promise<void> {
    this.#refused.set(daemonId, nextReadStamp());
    await this.wipe(daemonId, true);
  }

  /** Deletes a machine's copy: its row and its key. Never throws. The person's own unpair also forgets a refusal. */
  async wipe(daemonId: string, refused = false): Promise<void> {
    if (!refused) this.#refused.delete(daemonId);
    for (const listener of [...this.#listeners]) listener(daemonId);
    this.#wipes.set(daemonId, (this.#wipes.get(daemonId) ?? 0) + 1);
    this.#making.delete(daemonId);
    try {
      await this.#store.wipe(daemonId);
    } catch {
      // nothing more can be done here; the key goes with the page's storage
    }
  }
}

let held: OfflineCopy | undefined;

/** This document's copy, over the browser's IndexedDB (or memory where there is none). */
export const offlineCopy = (): OfflineCopy => {
  held ??= new OfflineCopy({ store: browserCopyStore() ?? new MemoryCopyStore() });
  return held;
};
