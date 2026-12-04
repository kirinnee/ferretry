/**
 * THE CHAT'S OFFLINE COPY (D2): the last {@link COPY_MESSAGES} text messages of each of a machine's
 * {@link COPY_FERRETS} most recently seen ferrets, sealed on this device, read back when the machine cannot be reached.
 *
 * Best effort and silent: a browser with no IndexedDB or no WebCrypto, a full disk or a row that will not open is an
 * empty copy, never an error on the chat. WIPE: the person's own unpair AND a `4403` (lead decision O2) delete a machine's
 * rows and key (`wipe`); the outbox is not here and is never touched by this file.
 */

import { newCopyKey, seal, unseal } from './copy-crypto.ts';
import { type CopyStore, rowKey, sealedOf, browserCopyStore, MemoryCopyStore } from './copy-store.ts';
import { COPY_FERRETS, type CopiedMessage } from './select-copy.ts';
import { RECORD_FORMAT } from '@ferretry/app';

/** What a read of one ferret's copy answers. */
export interface ReadCopy {
  readonly messages: readonly CopiedMessage[];
  /** Epoch milliseconds the copy was last written. */
  readonly savedAt: number;
}

export interface OfflineCopyOptions {
  readonly store: CopyStore;
  readonly now?: () => number;
  readonly crypto?: Crypto;
}

export class OfflineCopy {
  readonly #store: CopyStore;
  readonly #now: () => number;
  readonly #crypto: Crypto;

  constructor(options: OfflineCopyOptions) {
    this.#store = options.store;
    this.#now = options.now ?? Date.now;
    this.#crypto = options.crypto ?? globalThis.crypto;
  }

  /** Machines being wiped: a save that began before a wipe finishes into nothing (see {@link save}). */
  readonly #wipes = new Map<string, number>();
  /** Key creations in flight, so two saves at once seal under ONE key. */
  readonly #making = new Map<string, Promise<CryptoKey | undefined>>();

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

  /** Writes `messages` as this ferret's copy and drops the ferrets past the ten most recent. Never throws. */
  async save(daemonId: string, ferretId: string, messages: readonly CopiedMessage[]): Promise<void> {
    try {
      if (messages.length === 0) return;
      const epoch = this.#wipes.get(daemonId) ?? 0;
      const key = await this.#keyOf(daemonId, true);
      if (key === undefined) return;
      const binding = rowKey(daemonId, ferretId);
      const sealed = await seal(key, JSON.stringify(messages), binding, this.#crypto);
      // A wipe landed while this was sealing: writing now would leave a row (and a key) the person deleted.
      if ((this.#wipes.get(daemonId) ?? 0) !== epoch) return await this.#store.wipe(daemonId);
      await this.#store.put({
        format: RECORD_FORMAT,
        key: binding,
        daemonId,
        ferretId,
        savedAt: this.#now(),
        ...sealed,
      });
      const rows = [...(await this.#store.rows(daemonId))].sort((a, b) => b.savedAt - a.savedAt);
      for (const old of rows.slice(COPY_FERRETS)) await this.#store.delete(old.key);
      if ((this.#wipes.get(daemonId) ?? 0) !== epoch) await this.#store.wipe(daemonId);
    } catch {
      // a copy that cannot be written is simply not there
    }
  }

  /** This ferret's copy, or `null` when there is none or it will not open. Never throws. */
  async read(daemonId: string, ferretId: string): Promise<ReadCopy | null> {
    try {
      const key = await this.#keyOf(daemonId, false);
      if (key === undefined) return null;
      const row = (await this.#store.rows(daemonId)).find(candidate => candidate.ferretId === ferretId);
      if (row === undefined) return null;
      const text = await unseal(key, sealedOf(row), rowKey(daemonId, ferretId), this.#crypto);
      if (text === null) return null;
      const messages = JSON.parse(text) as CopiedMessage[];
      return Array.isArray(messages) ? { messages, savedAt: row.savedAt } : null;
    } catch {
      return null;
    }
  }

  /** Deletes a machine's copy: its rows and its key. Never throws. */
  async wipe(daemonId: string): Promise<void> {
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
