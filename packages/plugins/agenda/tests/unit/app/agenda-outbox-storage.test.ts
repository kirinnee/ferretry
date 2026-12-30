import { describe, expect, test } from 'bun:test';
import type { AgendaOutboxEntry } from '../../../app/features/outbox/agenda-outbox.ts';
import {
  AGENDA_OUTBOX_DATABASE,
  AGENDA_OUTBOX_STORE,
  browserAgendaOutboxBackend,
  IndexedDbAgendaOutboxBackend,
} from '../../../app/features/outbox/agenda-outbox-storage.ts';

const entry = (id: string): AgendaOutboxEntry => ({
  format: 1,
  id,
  daemonId: 'd',
  ferretId: 'f',
  itemId: 'A1',
  request: { route: 'act', body: { action: 'dismiss', id: 'A1' } },
  createdAt: '2026-10-30T10:00:00.000Z',
  seq: 1,
});

/** A just-enough IndexedDB: one object store, requests that answer on a microtask. */
const fakeFactory = () => {
  const rows = new Map<string, unknown>();
  const stores = new Set<string>();
  const opened: string[] = [];
  const database = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => stores.add(name),
    transaction: () => {
      const transaction: Record<string, unknown> = {
        objectStore: () => ({
          getAll: () => {
            const request: Record<string, unknown> = { result: [...rows.values()], error: null };
            queueMicrotask(() => (request.onsuccess as () => void)());
            return request;
          },
          put: (value: { id: string }) => rows.set(value.id, value),
          delete: (id: string) => rows.delete(id),
        }),
      };
      queueMicrotask(() => (transaction.oncomplete as (() => void) | undefined)?.());
      return transaction;
    },
  };
  const factory = {
    open: (name: string, version: number) => {
      opened.push(`${name}@${version}`);
      const request: Record<string, unknown> = { result: database, error: null };
      queueMicrotask(() => {
        (request.onupgradeneeded as () => void)();
        (request.onsuccess as () => void)();
      });
      return request;
    },
  };
  return { factory: factory as unknown as IDBFactory, rows, stores, opened };
};

describe('IndexedDbAgendaOutboxBackend', () => {
  test('keeps answers by request id in the agenda’s own outbox database and gives them back after a reload', async () => {
    const fake = fakeFactory();
    const backend = new IndexedDbAgendaOutboxBackend(fake.factory);
    await backend.put(entry('a'));
    await backend.put(entry('b'));
    await backend.delete('a');
    expect((await backend.all()).map(item => item.id)).toEqual(['b']);
    expect(AGENDA_OUTBOX_DATABASE).toBe('fy-agenda-outbox');
    expect(fake.opened).toEqual([`${AGENDA_OUTBOX_DATABASE}@1`]);
    expect([...fake.stores]).toEqual([AGENDA_OUTBOX_STORE]);
    expect((await new IndexedDbAgendaOutboxBackend(fake.factory).all()).map(item => item.id)).toEqual(['b']);
  });

  test('a landed message is kept beside the answers and is none of them, for this outbox and for one from before it', async () => {
    const fake = fakeFactory();
    const backend = new IndexedDbAgendaOutboxBackend(fake.factory);
    await backend.put(entry('a'));
    const row = {
      format: 3,
      id: 'landed:b',
      daemonId: 'd',
      createdAt: '2026-12-29T20:00:00.000Z',
      told: { id: 'deliver:an_1', ferret: 'f', text: 'The owner answered ^A1 (Bed): done' },
      sure: true,
      since: 1,
    } as const;
    await backend.keepLanded(row);
    fake.rows.set('junk', { format: 3 });
    expect((await backend.all()).map(item => item.id)).toEqual(['a']);
    expect(await backend.landed()).toEqual([row]);
    // The rule every older page reads the store with: the formats it knows, 1 and 2.
    expect([1, 2]).not.toContain((fake.rows.get('landed:b') as { format: number }).format);
    await backend.dropLanded('landed:b');
    expect(await backend.landed()).toEqual([]);
    expect((await backend.all()).map(item => item.id)).toEqual(['a']);
  });

  test('reads a row of another format as absent', async () => {
    const fake = fakeFactory();
    const backend = new IndexedDbAgendaOutboxBackend(fake.factory);
    await backend.put(entry('a'));
    fake.rows.set('old', { ...entry('old'), format: 0 });
    fake.rows.set('junk', 'text');
    fake.rows.set('round', { ...entry('round'), format: 2 });
    expect((await backend.all()).map(item => item.id)).toEqual(['a', 'round']);
  });

  test('has no backend where IndexedDB is missing, or reading it throws', () => {
    expect(browserAgendaOutboxBackend({})).toBeNull();
    expect(
      browserAgendaOutboxBackend({
        get indexedDB(): unknown {
          throw new Error('denied');
        },
      }),
    ).toBeNull();
    expect(browserAgendaOutboxBackend({ indexedDB: fakeFactory().factory })).not.toBeNull();
  });
});

/** An IndexedDB whose requests and transactions fail the way a test says. */
const failing = (how: 'open-error' | 'blocked' | 'read-error' | 'abort' | 'tx-error') => {
  const opens: string[] = [];
  const database = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const transaction: Record<string, unknown> = {
        error: how === 'abort' || how === 'tx-error' ? new Error('quota') : null,
        objectStore: () => ({
          getAll: () => {
            const request: Record<string, unknown> = {
              result: [],
              error: how === 'read-error' ? new Error('read') : null,
            };
            queueMicrotask(() => (request.onerror as () => void)());
            return request;
          },
          put: () => undefined,
          delete: () => undefined,
        }),
      };
      queueMicrotask(() => {
        if (how === 'abort') (transaction.onabort as () => void)();
        if (how === 'tx-error') (transaction.onerror as () => void)();
      });
      return transaction;
    },
  };
  const factory = {
    open: () => {
      opens.push('open');
      const request: Record<string, unknown> = {
        result: database,
        error: how === 'open-error' ? new Error('denied') : null,
      };
      queueMicrotask(() => {
        if (how === 'open-error') (request.onerror as () => void)();
        else if (how === 'blocked') (request.onblocked as () => void)();
        else {
          (request.onupgradeneeded as () => void)();
          (request.onsuccess as () => void)();
        }
      });
      return request;
    },
  };
  return { factory: factory as unknown as IDBFactory, opens };
};

describe('IndexedDbAgendaOutboxBackend failures', () => {
  test('says why it could not open, and tries to open again on the next call rather than remembering the failure', async () => {
    const fake = failing('open-error');
    const backend = new IndexedDbAgendaOutboxBackend(fake.factory);
    await expect(backend.all()).rejects.toThrow('denied');
    await expect(backend.all()).rejects.toThrow('denied');
    expect(fake.opens).toHaveLength(2);
  });

  test('refuses an upgrade that is blocked', async () => {
    const backend = new IndexedDbAgendaOutboxBackend(failing('blocked').factory);
    await expect(backend.put(entry('a'))).rejects.toThrow('upgrade is blocked');
  });

  test('keeps a database it opened, and does not create a store it already has', async () => {
    const fake = failing('read-error');
    const backend = new IndexedDbAgendaOutboxBackend(fake.factory);
    await expect(backend.all()).rejects.toThrow('read');
    await expect(backend.all()).rejects.toThrow('read');
    expect(fake.opens).toHaveLength(1);
  });

  test('fails a write whose transaction aborts or errors', async () => {
    await expect(new IndexedDbAgendaOutboxBackend(failing('abort').factory).put(entry('a'))).rejects.toThrow('quota');
    await expect(new IndexedDbAgendaOutboxBackend(failing('tx-error').factory).delete('a')).rejects.toThrow('quota');
  });
});
