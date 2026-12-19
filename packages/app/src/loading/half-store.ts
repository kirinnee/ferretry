import { databaseName } from '../storage/names.ts';
import type { HalfBytesCache } from './resolver.ts';

/**
 * WHERE A FETCHED CLIENT HALF IS KEPT: one IndexedDB database (`fy-plugin-halves`), a row per hash holding the bytes.
 * Content-addressed, so there is nothing to invalidate: a new version is a new hash.
 *
 * IT IS A CACHE, NOT A SOURCE OF TRUTH. Any page on this origin can write IndexedDB, so nothing here is believed: the
 * resolver re-hashes what it reads on every read and drops a row that does not match the signed hash (docs/pwa-release-
 * signing.md says the same of the release cache). A store that cannot open (private window, blocked storage) simply keeps
 * nothing and every half is fetched again.
 */

const STORE = 'halves';

/** The most one device keeps: past it the oldest-written rows go. A half is one built file. */
const MAX_ROWS = 64;

interface Row {
  readonly bytes: ArrayBuffer;
  readonly savedAt: number;
}

const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('storage failed'));
  });

const settled = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('storage aborted'));
  });

export class IndexedDbHalfStore implements HalfBytesCache {
  #opened: Promise<IDBDatabase | undefined> | undefined;

  constructor(
    private readonly factory: IDBFactory | undefined,
    private readonly now: () => number,
  ) {}

  #open(): Promise<IDBDatabase | undefined> {
    this.#opened ??= (async () => {
      if (this.factory === undefined) return undefined;
      try {
        const opening = this.factory.open(databaseName('plugin-halves'), 1);
        opening.onupgradeneeded = () => {
          if (!opening.result.objectStoreNames.contains(STORE)) opening.result.createObjectStore(STORE);
        };
        return await request(opening);
      } catch {
        return undefined;
      }
    })();
    return this.#opened;
  }

  async get(hash: string): Promise<Uint8Array | undefined> {
    const db = await this.#open();
    if (db === undefined) return undefined;
    const row = (await request(db.transaction(STORE, 'readonly').objectStore(STORE).get(hash))) as Row | undefined;
    // A row of another shape is a miss; the resolver re-hashes what is left.
    return row?.bytes instanceof ArrayBuffer ? new Uint8Array(row.bytes) : undefined;
  }

  async put(hash: string, bytes: Uint8Array): Promise<void> {
    const db = await this.#open();
    if (db === undefined) return;
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const copy = bytes.slice().buffer;
    store.put({ bytes: copy, savedAt: this.now() } satisfies Row, hash);
    // Keep the newest rows; the oldest-written go.
    const keys = (await request(store.getAllKeys())) as IDBValidKey[];
    if (keys.length > MAX_ROWS) {
      const rows = await Promise.all(
        keys.map(async key => ({ key, savedAt: ((await request(store.get(key))) as Row | undefined)?.savedAt ?? 0 })),
      );
      rows.sort((a, b) => a.savedAt - b.savedAt);
      for (const old of rows.slice(0, keys.length - MAX_ROWS)) store.delete(old.key);
    }
    await settled(tx);
  }

  async drop(hash: string): Promise<void> {
    const db = await this.#open();
    if (db === undefined) return;
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(hash);
    await settled(tx);
  }
}
