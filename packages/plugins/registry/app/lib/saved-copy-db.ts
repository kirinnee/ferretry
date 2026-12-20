/** IndexedDB is only a carrier: its values are parsed and verified by SavedCopies before use. */
import { databaseName } from '@ferretry/app';

export interface SavedCopyDatabase {
  index(): Promise<unknown>;
  body(key: string): Promise<unknown>;
  /** Compare the small index and write bodies/deletions in the SAME transaction. */
  commit(
    expected: number,
    index: unknown,
    bodies: ReadonlyMap<string, unknown>,
    remove: readonly string[],
  ): Promise<boolean>;
  sweep(live: ReadonlySet<string>): Promise<void>;
}

export class IndexedDbSavedCopyDatabase implements SavedCopyDatabase {
  constructor(private readonly factory: Pick<IDBFactory, 'open'> | undefined = globalThis.indexedDB) {}

  async #open(): Promise<IDBDatabase> {
    if (this.factory === undefined) throw new Error('saved storage unavailable');
    return await new Promise((resolve, reject) => {
      const request = this.factory!.open(databaseName('registry-copies'), 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('index');
        request.result.createObjectStore('bodies');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('saved storage unavailable'));
      request.onblocked = () => reject(new Error('saved storage unavailable'));
    });
  }

  async #read(store: string, key: string): Promise<unknown> {
    const db = await this.#open();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result as unknown);
        request.onerror = () => reject(new Error('saved storage unavailable'));
      });
    } finally {
      db.close();
    }
  }

  index(): Promise<unknown> {
    return this.#read('index', 'library');
  }
  body(key: string): Promise<unknown> {
    return this.#read('bodies', key);
  }

  async commit(
    expected: number,
    index: unknown,
    bodies: ReadonlyMap<string, unknown>,
    remove: readonly string[],
  ): Promise<boolean> {
    const db = await this.#open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(['index', 'bodies'], 'readwrite');
        const indices = tx.objectStore('index');
        const request = indices.get('library');
        let matched = false;
        request.onsuccess = () => {
          const current: unknown = request.result;
          const version =
            current === undefined
              ? 0
              : typeof current === 'object' &&
                  current !== null &&
                  'version' in current &&
                  typeof current.version === 'number' &&
                  Number.isSafeInteger(current.version) &&
                  current.version >= 0
                ? current.version
                : -1;
          if (version !== expected) return;
          matched = true;
          indices.put(index, 'library');
          const stored = tx.objectStore('bodies');
          for (const key of remove) stored.delete(key);
          for (const [key, body] of bodies) stored.put(body, key);
        };
        tx.oncomplete = () => resolve(matched);
        tx.onabort = () => reject(new Error('saved storage write refused'));
        tx.onerror = () => reject(new Error('saved storage write refused'));
      });
    } finally {
      db.close();
    }
  }

  /** Re-read the current index INSIDE this transaction: never sweep another tab's newly saved body. */
  async sweep(_live: ReadonlySet<string>): Promise<void> {
    const db = await this.#open();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['index', 'bodies'], 'readwrite');
        const request = tx.objectStore('index').get('library');
        request.onsuccess = () => {
          const value = request.result as { copies?: { items?: { key?: string }[] }[] } | undefined;
          const live = new Set(
            value?.copies?.flatMap(
              copy => copy.items?.flatMap(item => (typeof item.key === 'string' ? [item.key] : [])) ?? [],
            ) ?? [],
          );
          const bodies = tx.objectStore('bodies');
          const cursor = bodies.openKeyCursor();
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (row === null) return;
            if (!live.has(String(row.key))) bodies.delete(row.primaryKey);
            row.continue();
          };
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error('saved storage unavailable'));
        tx.onerror = () => reject(new Error('saved storage unavailable'));
      });
    } finally {
      db.close();
    }
  }
}
