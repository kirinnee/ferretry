/**
 * An in-memory IndexedDB with the parts the sync cache uses: versioned databases with an upgrade step, object stores
 * (in-line key path or explicit keys), one-level indexes, requests that answer in order, and TRANSACTIONS that are
 * serial per database and atomic (what a transaction wrote lands when it completes; a failed one leaves nothing).
 *
 * It is for tests only. Its one deliberate fidelity is the one the cache's correctness leans on: two transactions on one
 * database never overlap, so a read-compare-write inside one transaction is a real compare-and-set against another tab.
 */

type Key = string;

interface StoreData {
  keyPath: string | undefined;
  indexes: Map<string, string>;
  rows: Map<Key, unknown>;
}

interface DbData {
  version: number;
  stores: Map<string, StoreData>;
  /** The tail of the transactions: the next one starts when it settles. */
  tail: Promise<void>;
}

export interface FakeIdb {
  readonly factory: IDBFactory;
  /** Everything every database holds, as plain text: what a person reading the raw files would see. */
  raw(): string;
  /** The rows of one store, by key. */
  rows(database: string, store: string): Map<string, unknown>;
  /** The next transaction that writes fails with this error when it would complete, and leaves nothing. */
  failNextCommit(message?: string): void;
  /** Transactions started (every `transaction()` call). */
  readonly transactions: () => number;
  /** Every `open()` call. */
  readonly opens: () => number;
}

/** What the fake drives on a request: the answer, the failure and the handlers the code under test sets. */
interface FakeRequest<T> {
  result?: T;
  error?: Error;
  onsuccess?: () => void;
  onerror?: () => void;
  onupgradeneeded?: () => void;
}

const fakeRequest = <T>(): FakeRequest<T> => ({});

/** The one place a fake request is presented as the DOM request the code under test expects. */
const asRequest = <R extends IDBRequest | IDBOpenDBRequest>(fake: FakeRequest<unknown>): R => fake as unknown as R;

export function fakeIdb(): FakeIdb {
  const databases = new Map<string, DbData>();
  let failure: string | undefined;
  let started = 0;
  let opened = 0;

  const storeOf = (
    data: StoreData,
    work: Map<string, Map<Key, unknown>>,
    name: string,
    transaction: Tx,
  ): IDBObjectStore => {
    const table = (): Map<Key, unknown> => work.get(name) as Map<Key, unknown>;
    const keyOf = (value: unknown, key?: IDBValidKey): Key => {
      if (key !== undefined) return String(key);
      if (data.keyPath === undefined) throw new Error('no key for a row of a store without a key path');
      return String((value as Record<string, unknown>)[data.keyPath]);
    };
    const ask = <T>(run: () => T): IDBRequest<T> => transaction.enqueue(run);
    const indexed = (field: string, only: unknown): unknown[] =>
      [...table().values()].filter(value => (value as Record<string, unknown>)[field] === only);
    return {
      get: (key: IDBValidKey) => ask(() => table().get(String(key))),
      getAll: () => ask(() => [...table().values()]),
      getAllKeys: () => ask(() => [...table().keys()]),
      count: () => ask(() => table().size),
      put: (value: unknown, key?: IDBValidKey) =>
        ask(() => {
          if (transaction.mode === 'readonly') throw new Error('a read-only transaction cannot write');
          const at = keyOf(value, key);
          table().set(at, value);
          return at;
        }),
      delete: (key: IDBValidKey) =>
        ask(() => {
          if (transaction.mode === 'readonly') throw new Error('a read-only transaction cannot write');
          table().delete(String(key));
          return undefined;
        }),
      createIndex: (name: string, keyPath: string) => {
        data.indexes.set(name, keyPath);
        return undefined as unknown as IDBIndex;
      },
      index: (name: string) => {
        const field = data.indexes.get(name);
        if (field === undefined) throw new Error(`no index ${name}`);
        return {
          getAll: (only: IDBValidKey) => ask(() => indexed(field, only)),
          getAllKeys: (only: IDBValidKey) =>
            ask(() =>
              [...table().entries()]
                .filter(([, value]) => (value as Record<string, unknown>)[field] === only)
                .map(([key]) => key),
            ),
        } as unknown as IDBIndex;
      },
    } as unknown as IDBObjectStore;
  };

  class Tx {
    onerror: (() => void) | null = null;
    oncomplete: (() => void) | null = null;
    onabort: (() => void) | null = null;
    error: Error | null = null;
    readonly #queue: { run: () => unknown; request: FakeRequest<unknown> }[] = [];
    readonly #work = new Map<string, Map<Key, unknown>>();
    #running = false;
    #failed: Error | undefined;

    constructor(
      readonly database: DbData,
      readonly names: readonly string[],
      readonly mode: IDBTransactionMode,
      readonly start: Promise<void>,
      readonly finish: () => void,
    ) {
      for (const name of names) this.#work.set(name, new Map(database.stores.get(name)?.rows));
      void start.then(() => this.#pump());
    }

    enqueue<T>(run: () => T): IDBRequest<T> {
      const req = fakeRequest<T>();
      this.#queue.push({ run, request: req });
      if (this.#started) queueMicrotask(() => this.#pump());
      return asRequest<IDBRequest<T>>(req);
    }

    #started = false;

    objectStore(name: string): IDBObjectStore {
      const data = this.database.stores.get(name);
      if (data === undefined || !this.names.includes(name)) throw new Error(`no store ${name} in this transaction`);
      return storeOf(data, this.#work, name, this);
    }

    #pump(): void {
      this.#started = true;
      if (this.#running) return;
      this.#running = true;
      queueMicrotask(() => this.#step());
    }

    #step(): void {
      const next = this.#queue.shift();
      if (next === undefined) {
        this.#running = false;
        // The callbacks may have asked for more: only a tick with nothing asked completes the transaction.
        setTimeout(() => {
          if (this.#queue.length === 0 && !this.#running) this.#complete();
          else this.#pump();
        }, 0);
        return;
      }
      try {
        const result = next.run();
        next.request.result = result;
        next.request.onsuccess?.();
      } catch (error) {
        this.#failed = error instanceof Error ? error : new Error(String(error));
        next.request.error = this.#failed;
        next.request.onerror?.();
      }
      queueMicrotask(() => this.#step());
    }

    #complete(): void {
      const refused =
        this.#failed ?? (failure !== undefined && this.mode === 'readwrite' ? new Error(failure) : undefined);
      if (refused !== undefined) {
        if (this.#failed === undefined) failure = undefined;
        this.error = refused;
        this.onerror?.();
        this.onabort?.();
        this.finish();
        return;
      }
      if (this.mode === 'readwrite')
        for (const [name, rows] of this.#work) (this.database.stores.get(name) as StoreData).rows = rows;
      this.oncomplete?.();
      this.finish();
    }
  }

  const factory = {
    open: (name: string, version = 1) => {
      opened += 1;
      const opening = fakeRequest<IDBDatabase>();
      queueMicrotask(() => {
        let data = databases.get(name);
        const upgrading = data === undefined || data.version < version;
        if (data === undefined) {
          data = { version, stores: new Map(), tail: Promise.resolve() };
          databases.set(name, data);
        }
        const db = data;
        const handle = {
          objectStoreNames: { contains: (store: string) => db.stores.has(store) },
          createObjectStore: (store: string, options?: { keyPath?: string }) => {
            const created: StoreData = { keyPath: options?.keyPath, indexes: new Map(), rows: new Map() };
            db.stores.set(store, created);
            return storeOf(created, new Map([[store, created.rows]]), store, {
              mode: 'readwrite',
              enqueue: <T>(run: () => T) => {
                const req = fakeRequest<T>();
                req.result = run();
                return asRequest<IDBRequest<T>>(req);
              },
            } as unknown as Tx);
          },
          deleteObjectStore: (store: string) => void db.stores.delete(store),
          transaction: (names: string | string[], mode: IDBTransactionMode = 'readonly') => {
            started += 1;
            const list = typeof names === 'string' ? [names] : names;
            let release!: () => void;
            const finished = new Promise<void>(resolve => (release = resolve));
            const previous = db.tail;
            db.tail = previous.then(() => finished);
            return new Tx(db, list, mode, previous, release) as unknown as IDBTransaction;
          },
          close: () => undefined,
        } as unknown as IDBDatabase;
        opening.result = handle;
        if (upgrading) {
          db.version = version;
          opening.onupgradeneeded?.();
        }
        opening.onsuccess?.();
      });
      return asRequest<IDBOpenDBRequest>(opening);
    },
    deleteDatabase: (name: string) => {
      const req = fakeRequest<undefined>();
      queueMicrotask(() => {
        databases.delete(name);
        req.onsuccess?.();
      });
      return asRequest<IDBOpenDBRequest>(req);
    },
  } as unknown as IDBFactory;

  return {
    factory,
    raw: () =>
      JSON.stringify(
        [...databases].map(([name, data]) => [
          name,
          [...data.stores].map(([store, table]) => [
            store,
            [...table.rows].map(([key, value]) => [key, describe(value)]),
          ]),
        ]),
      ),
    rows: (database, store) => databases.get(database)?.stores.get(store)?.rows ?? new Map(),
    failNextCommit: (message = 'quota') => {
      failure = message;
    },
    transactions: () => started,
    opens: () => opened,
  };
}

/** A row as text: byte arrays and buffers as what they hold, so a clear-text value inside one is found by a search. */
function describe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, inner: unknown) => {
      if (inner instanceof Uint8Array) return `bytes:${Array.from(inner).join(',')}`;
      if (inner instanceof ArrayBuffer) return `buffer:${Array.from(new Uint8Array(inner)).join(',')}`;
      return inner;
    }),
  );
}
