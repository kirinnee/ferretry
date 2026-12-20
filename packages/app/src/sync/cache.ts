import type { SyncVersion } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { z } from 'zod';
import { databaseName } from '../storage/names.ts';
import { RECORD_FORMAT } from '../storage/records.ts';

/**
 * What a device keeps of one object between visits: the value AND the version it is at, as one row. They are written
 * together and read together, so a resume point is never newer than the value it stands for (relay protocol §14).
 */
export interface HeldObject {
  readonly id: string;
  readonly version: SyncVersion;
  readonly value: JsonValue | undefined;
  /** When this copy was last known to be current (epoch ms): the "as of" of a screen drawn before the daemon answers. */
  readonly asOf: number;
}

/** The cache, as the store needs it. Every call is for ONE daemon: a machine's objects never reach another's screen. */
export interface SyncCache {
  /** Everything held for this daemon. A row that does not read back whole is left out, never repaired. */
  load(daemonId: string): Promise<readonly HeldObject[]>;
  /** One transaction: every row in `rows` is written, or none. `drop` rows are deleted in the same transaction. */
  commit(daemonId: string, rows: readonly HeldObject[], drop: readonly string[]): Promise<void>;
  /** Forget a daemon (an unpair). */
  wipe(daemonId: string): Promise<void>;
}

/** An in-memory cache: a browser that refuses IndexedDB, and every test. */
export class MemorySyncCache implements SyncCache {
  readonly #rows = new Map<string, Map<string, HeldObject>>();

  async load(daemonId: string): Promise<readonly HeldObject[]> {
    return [...(this.#rows.get(daemonId)?.values() ?? [])];
  }

  async commit(daemonId: string, rows: readonly HeldObject[], drop: readonly string[]): Promise<void> {
    const held = this.#rows.get(daemonId) ?? new Map<string, HeldObject>();
    for (const id of drop) held.delete(id);
    for (const row of rows) held.set(row.id, row);
    this.#rows.set(daemonId, held);
  }

  async wipe(daemonId: string): Promise<void> {
    this.#rows.delete(daemonId);
  }
}

const RowSchema = z.strictObject({
  format: z.literal(RECORD_FORMAT),
  daemonId: z.string(),
  id: z.string(),
  version: z.strictObject({ epoch: z.number().int().min(0), seq: z.number().int().min(0) }),
  value: z.json().optional(),
  asOf: z.number(),
});

const STORE = 'objects';
const DATABASE_VERSION = 1;

function request<T>(from: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    from.onsuccess = () => resolve(from.result);
    from.onerror = () => reject(from.error ?? new Error('indexedDB request failed'));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('indexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('indexedDB transaction aborted'));
  });
}

/**
 * The cache in IndexedDB (`fy-sync`, one row per object, keyed by daemon id and object id). Anything on this origin can
 * write a row, so a row is read back through its schema and one that does not parse, or names another daemon, is a miss.
 * Rows are not sealed: they hold the machine's own state the device may already draw, and the held reads' sealing
 * (`held-store.ts`) is the place a body that must not rest in the clear lives — declared in §14's gaps, not hidden.
 */
export class IndexedDbSyncCache implements SyncCache {
  #database: Promise<IDBDatabase> | undefined;

  constructor(private readonly factory: IDBFactory) {}

  #open(): Promise<IDBDatabase> {
    this.#database ??= new Promise((resolve, reject) => {
      const opening = this.factory.open(databaseName('sync'), DATABASE_VERSION);
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore(STORE, { keyPath: 'key' });
      };
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error ?? new Error('indexedDB open failed'));
    });
    return this.#database;
  }

  async load(daemonId: string): Promise<readonly HeldObject[]> {
    const database = await this.#open();
    const all = await request<unknown[]>(database.transaction(STORE, 'readonly').objectStore(STORE).getAll());
    const rows: HeldObject[] = [];
    for (const raw of all) {
      const row = RowSchema.safeParse((raw as { row?: unknown }).row);
      if (!row.success || row.data.daemonId !== daemonId) continue;
      rows.push({ id: row.data.id, version: row.data.version, value: row.data.value, asOf: row.data.asOf });
    }
    return rows;
  }

  async commit(daemonId: string, rows: readonly HeldObject[], drop: readonly string[]): Promise<void> {
    const database = await this.#open();
    const transaction = database.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    for (const id of drop) store.delete(keyOf(daemonId, id));
    for (const row of rows) {
      store.put({ key: keyOf(daemonId, row.id), row: { format: RECORD_FORMAT, daemonId, ...row } });
    }
    await done(transaction);
  }

  async wipe(daemonId: string): Promise<void> {
    const database = await this.#open();
    const transaction = database.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    const keys = await request<IDBValidKey[]>(store.getAllKeys());
    for (const key of keys) if (String(key).startsWith(`${daemonId}\u0000`)) store.delete(key);
    await done(transaction);
  }
}

const keyOf = (daemonId: string, id: string): string => `${daemonId}\u0000${id}`;
