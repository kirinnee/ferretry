/**
 * The outbox's storage in a browser: one IndexedDB object store of entries keyed by request id, in the agenda's own
 * database (`fy-agenda-outbox`), apart from any cache, so a cache that is emptied can never take an answer the owner gave
 * and has not yet got through. Every row carries its format (`1`, or `2` for a reply to a round and for a refused answer, which an app
 * from before those must leave alone); a row of another format is read as absent. The database is
 * opened once and reused; a failed open is retried by the next call rather than remembered.
 */

import { databaseName, RECORD_FORMAT } from '../../shell.ts';
import {
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  LANDED_ROW_FORMAT,
  type LandedRow,
  type LandedStore,
  LATER_ROW_FORMAT,
} from './agenda-outbox.ts';

export const AGENDA_OUTBOX_DATABASE = databaseName('agenda-outbox');
export const AGENDA_OUTBOX_STORE = 'outbox';

const isCurrentRow = (row: unknown): row is AgendaOutboxEntry =>
  typeof row === 'object' &&
  row !== null &&
  ((row as { readonly format?: unknown }).format === RECORD_FORMAT ||
    (row as { readonly format?: unknown }).format === LATER_ROW_FORMAT) &&
  typeof (row as { readonly id?: unknown }).id === 'string';

const isLandedRow = (row: unknown): row is LandedRow =>
  typeof row === 'object' &&
  row !== null &&
  (row as { readonly format?: unknown }).format === LANDED_ROW_FORMAT &&
  typeof (row as { readonly told?: { readonly text?: unknown } }).told?.text === 'string';

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

const transactionComplete = (transaction: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });

const openDatabase = (factory: IDBFactory): Promise<IDBDatabase> =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(AGENDA_OUTBOX_DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AGENDA_OUTBOX_STORE))
        request.result.createObjectStore(AGENDA_OUTBOX_STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('could not open the agenda outbox'));
    request.onblocked = () => reject(new Error('the agenda outbox upgrade is blocked'));
  });

export class IndexedDbAgendaOutboxBackend implements AgendaOutboxBackend, LandedStore {
  readonly #factory: IDBFactory;
  #database: Promise<IDBDatabase> | null = null;

  constructor(factory: IDBFactory) {
    this.#factory = factory;
  }

  async all(): Promise<readonly AgendaOutboxEntry[]> {
    return (await this.#rows()).filter(isCurrentRow);
  }

  async landed(): Promise<readonly LandedRow[]> {
    return (await this.#rows()).filter(isLandedRow);
  }

  keepLanded(row: LandedRow): Promise<void> {
    return this.#put(row);
  }

  dropLanded(id: string): Promise<void> {
    return this.delete(id);
  }

  async #rows(): Promise<readonly unknown[]> {
    const transaction = (await this.#open()).transaction(AGENDA_OUTBOX_STORE, 'readonly');
    return await requestResult(transaction.objectStore(AGENDA_OUTBOX_STORE).getAll());
  }

  put(entry: AgendaOutboxEntry): Promise<void> {
    return this.#put(entry);
  }

  async #put(entry: AgendaOutboxEntry | LandedRow): Promise<void> {
    const transaction = (await this.#open()).transaction(AGENDA_OUTBOX_STORE, 'readwrite');
    transaction.objectStore(AGENDA_OUTBOX_STORE).put(entry);
    await transactionComplete(transaction);
  }

  async delete(id: string): Promise<void> {
    const transaction = (await this.#open()).transaction(AGENDA_OUTBOX_STORE, 'readwrite');
    transaction.objectStore(AGENDA_OUTBOX_STORE).delete(id);
    await transactionComplete(transaction);
  }

  #open(): Promise<IDBDatabase> {
    if (this.#database !== null) return this.#database;
    const opening = openDatabase(this.#factory);
    this.#database = opening;
    opening.catch(() => {
      if (this.#database === opening) this.#database = null;
    });
    return opening;
  }
}

/** The browser's backend, or `null` where IndexedDB is missing or merely reading it throws. */
export const browserAgendaOutboxBackend = (
  source: { readonly indexedDB?: unknown } = globalThis as { readonly indexedDB?: unknown },
): IndexedDbAgendaOutboxBackend | null => {
  try {
    const factory = source.indexedDB as IDBFactory | undefined;
    return factory && typeof factory.open === 'function' ? new IndexedDbAgendaOutboxBackend(factory) : null;
  } catch {
    return null;
  }
};
