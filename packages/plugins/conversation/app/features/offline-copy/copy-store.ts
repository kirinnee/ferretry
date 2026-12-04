/**
 * WHERE THE OFFLINE COPY LIVES: its own IndexedDB `fy-conversation-offline` (apart from the outbox's `fy-conversation`,
 * so wiping a copy can never touch a message the person typed and has not sent).
 *
 * Two stores: `keys` (one non-extractable CryptoKey per machine) and `copies` (one sealed row per machine and ferret).
 * Wiping a machine deletes its rows and its key; when no machine's key is left the database itself is deleted.
 * Every row carries `format: 1`; a row of another format is read as absent.
 */

import { databaseName, RECORD_FORMAT } from '@ferretry/app';
import type { Sealed } from './copy-crypto.ts';

const COPY_DATABASE = databaseName('conversation-offline');
const KEY_STORE = 'keys';
const COPY_STORE = 'copies';

/** One ferret's sealed copy on one machine. */
export interface CopyRow {
  readonly format: typeof RECORD_FORMAT;
  /** `<daemonId>\u0000<ferretId>`. */
  readonly key: string;
  readonly daemonId: string;
  readonly ferretId: string;
  /** Epoch milliseconds the copy was written: what "most recent" and "as of" read. */
  readonly savedAt: number;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}

export const rowKey = (daemonId: string, ferretId: string): string => `${daemonId}\u0000${ferretId}`;

/** What the copy needs of its storage. */
export interface CopyStore {
  key(daemonId: string): Promise<CryptoKey | undefined>;
  putKey(daemonId: string, key: CryptoKey): Promise<void>;
  rows(daemonId: string): Promise<readonly CopyRow[]>;
  put(row: CopyRow): Promise<void>;
  delete(key: string): Promise<void>;
  /** Deletes the machine's rows and key; the database itself when that was the last key. */
  wipe(daemonId: string): Promise<void>;
}

export const sealedOf = (row: CopyRow): Sealed => ({ iv: row.iv, data: row.data });

/** A Map-backed store: a test's, and what a browser with no IndexedDB gets (nothing outlives the tab). */
export class MemoryCopyStore implements CopyStore {
  readonly #keys = new Map<string, CryptoKey>();
  readonly #rows = new Map<string, CopyRow>();
  async key(daemonId: string) {
    return this.#keys.get(daemonId);
  }
  async putKey(daemonId: string, key: CryptoKey) {
    this.#keys.set(daemonId, key);
  }
  async rows(daemonId: string) {
    return [...this.#rows.values()].filter(row => row.daemonId === daemonId);
  }
  async put(row: CopyRow) {
    this.#rows.set(row.key, row);
  }
  async delete(key: string) {
    this.#rows.delete(key);
  }
  async wipe(daemonId: string) {
    this.#keys.delete(daemonId);
    for (const [key, row] of [...this.#rows]) if (row.daemonId === daemonId) this.#rows.delete(key);
  }
  /** What a test reads to prove a wipe left nothing. */
  size(): number {
    return this.#keys.size + this.#rows.size;
  }
}

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

const completes = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });

const isRow = (row: unknown): row is CopyRow =>
  typeof row === 'object' &&
  row !== null &&
  (row as { readonly format?: unknown }).format === RECORD_FORMAT &&
  typeof (row as { readonly key?: unknown }).key === 'string' &&
  typeof (row as { readonly daemonId?: unknown }).daemonId === 'string';

export class IndexedDbCopyStore implements CopyStore {
  readonly #factory: IDBFactory;
  #database: Promise<IDBDatabase> | null = null;

  constructor(factory: IDBFactory) {
    this.#factory = factory;
  }

  #open(): Promise<IDBDatabase> {
    if (this.#database !== null) return this.#database;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.#factory.open(COPY_DATABASE, 1);
      request.onupgradeneeded = () => {
        const names = request.result.objectStoreNames;
        if (!names.contains(KEY_STORE)) request.result.createObjectStore(KEY_STORE);
        if (!names.contains(COPY_STORE)) request.result.createObjectStore(COPY_STORE, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('could not open the offline copy'));
      request.onblocked = () => reject(new Error('the offline copy upgrade is blocked'));
    });
    this.#database = opening;
    opening.catch(() => {
      if (this.#database === opening) this.#database = null;
    });
    return opening;
  }

  async key(daemonId: string) {
    const transaction = (await this.#open()).transaction(KEY_STORE, 'readonly');
    const key = await done(transaction.objectStore(KEY_STORE).get(daemonId));
    return key as CryptoKey | undefined;
  }

  async putKey(daemonId: string, key: CryptoKey) {
    const transaction = (await this.#open()).transaction(KEY_STORE, 'readwrite');
    transaction.objectStore(KEY_STORE).put(key, daemonId);
    await completes(transaction);
  }

  async rows(daemonId: string) {
    const transaction = (await this.#open()).transaction(COPY_STORE, 'readonly');
    const rows = (await done(transaction.objectStore(COPY_STORE).getAll())) as unknown[];
    return rows.filter(isRow).filter(row => row.daemonId === daemonId);
  }

  async put(row: CopyRow) {
    const transaction = (await this.#open()).transaction(COPY_STORE, 'readwrite');
    transaction.objectStore(COPY_STORE).put(row);
    await completes(transaction);
  }

  async delete(key: string) {
    const transaction = (await this.#open()).transaction(COPY_STORE, 'readwrite');
    transaction.objectStore(COPY_STORE).delete(key);
    await completes(transaction);
  }

  async wipe(daemonId: string) {
    const database = await this.#open();
    const transaction = database.transaction([KEY_STORE, COPY_STORE], 'readwrite');
    const copies = transaction.objectStore(COPY_STORE);
    const rows = (await done(copies.getAll())) as unknown[];
    for (const row of rows) if (isRow(row) && row.daemonId === daemonId) copies.delete(row.key);
    transaction.objectStore(KEY_STORE).delete(daemonId);
    await completes(transaction);
    const left = database.transaction(KEY_STORE, 'readonly');
    if ((await done(left.objectStore(KEY_STORE).count())) > 0) return;
    // The last machine is gone: the database goes with it, so no empty shell with this name is left behind.
    database.close();
    this.#database = null;
    await new Promise<void>(resolve => {
      const request = this.#factory.deleteDatabase(COPY_DATABASE);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  }
}

/** The browser's store, or `null` where IndexedDB is missing or merely reading it throws. */
export const browserCopyStore = (source: { readonly indexedDB?: unknown } = globalThis): IndexedDbCopyStore | null => {
  try {
    const factory = source.indexedDB as IDBFactory | undefined;
    return factory && typeof factory.open === 'function' ? new IndexedDbCopyStore(factory) : null;
  } catch {
    return null;
  }
};
