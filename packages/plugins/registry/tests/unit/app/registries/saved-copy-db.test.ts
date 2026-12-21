import { describe, expect, it } from 'bun:test';
import { IndexedDbSavedCopyDatabase } from '../../../../app/lib/saved-copy-db.ts';

/** Scripted transactions publish writes only on complete, so request success cannot masquerade as a save. */
class Database {
  readonly stores = new Map<string, Map<string, unknown>>();
  failOpen = false;
  abort = false;
  closed = 0;
  readonly names: string[] = [];
  open(name: string): IDBOpenDBRequest {
    this.names.push(name);
    const fresh = this.stores.size === 0;
    const request = {
      onsuccess: undefined,
      onerror: undefined,
      onupgradeneeded: undefined,
      onblocked: undefined,
      result: {
        createObjectStore: (key: string) => this.stores.set(key, new Map()),
        close: () => {
          this.closed += 1;
        },
        transaction: (_names: string | string[], mode?: string) => {
          const pending = new Map([...this.stores].map(([key, rows]) => [key, new Map(rows)]));
          const tx = {
            oncomplete: undefined,
            onabort: undefined,
            onerror: undefined,
            objectStore: (key: string) => ({
              get: (key: string) => {
                const req = { result: undefined as unknown, onsuccess: undefined };
                queueMicrotask(() => {
                  req.result = pending.get('index')?.get(key) ?? pending.get('bodies')?.get(key);
                  (req.onsuccess as unknown as () => void)?.();
                });
                return req;
              },
              put: (value: unknown, id: string) => {
                pending.get(key)!.set(id, structuredClone(value));
              },
              delete: (id: string) => {
                pending.get(key)!.delete(id);
              },
              openKeyCursor: () => {
                const rows = [...pending.get(key)!];
                let offset = 0;
                const req = { onsuccess: undefined, result: null as unknown };
                const next = (): void => {
                  queueMicrotask(() => {
                    const row = rows[offset++];
                    req.result =
                      row === undefined
                        ? null
                        : {
                            key: row[0],
                            primaryKey: row[0],
                            delete: () => {
                              throw new DOMException('a key-only cursor cannot delete', 'InvalidStateError');
                            },
                            continue: next,
                          };
                    (req.onsuccess as unknown as () => void)?.();
                  });
                };
                next();
                return req;
              },
            }),
          };
          setTimeout(() => {
            if (this.abort) (tx.onabort as unknown as () => void)?.();
            else {
              if (mode === 'readwrite') {
                this.stores.clear();
                for (const [key, values] of pending) this.stores.set(key, values);
              }
              (tx.oncomplete as unknown as () => void)?.();
            }
          }, 0);
          return tx;
        },
      },
    };
    queueMicrotask(() => {
      if (this.failOpen) (request.onerror as unknown as () => void)?.();
      else {
        if (fresh) (request.onupgradeneeded as unknown as () => void)?.();
        (request.onsuccess as unknown as () => void)?.();
      }
    });
    return request as unknown as IDBOpenDBRequest;
  }
}

describe('saved-copy IndexedDB transactions', () => {
  it('keeps only metadata in index, bodies separately, and resolves only after transaction commit', async () => {
    const db = new Database();
    const store = new IndexedDbSavedCopyDatabase(db);
    expect(await store.index()).toBeUndefined();
    expect(await store.commit(0, { version: 1, copies: [] }, new Map([['item', { bytes: 'body' }]]), [])).toBe(true);
    expect(await store.index()).toEqual({ version: 1, copies: [] });
    expect(await store.body('item')).toEqual({ bytes: 'body' });
    expect(db.names[0]).toBe('fy-registry-copies');
    expect(db.closed).toBeGreaterThan(0);
    expect(await store.commit(0, { version: 1 }, new Map([['wrong', 'bad']]), ['item'])).toBe(false);
    expect(await store.body('item')).toEqual({ bytes: 'body' });
    expect(await store.body('wrong')).toBeUndefined();
  });

  it('a quota abort leaves the index and all bodies at the previous complete save', async () => {
    const db = new Database();
    const store = new IndexedDbSavedCopyDatabase(db);
    await store.commit(0, { version: 1 }, new Map([['kept', 'body']]), []);
    db.abort = true;
    await expect(store.commit(1, { version: 2 }, new Map([['new', 'partial']]), ['kept'])).rejects.toThrow();
    db.abort = false;
    expect(await store.index()).toEqual({ version: 1 });
    expect(await store.body('kept')).toBe('body');
    expect(await store.body('new')).toBeUndefined();
  });

  it('sweeps orphan bodies against the index inside the transaction', async () => {
    const store = new IndexedDbSavedCopyDatabase(new Database());
    await store.commit(
      0,
      { version: 1, copies: [{ items: [{ key: 'live' }] }] },
      new Map([
        ['orphan', 'lost'],
        ['live', 'kept'],
      ]),
      [],
    );
    await store.sweep(new Set());
    expect(await store.body('orphan')).toBeUndefined();
    expect(await store.body('live')).toBe('kept');
  });

  it('reports unsupported and refused IndexedDB without exposing any stored content', async () => {
    await expect(new IndexedDbSavedCopyDatabase(undefined).index()).rejects.toThrow('saved storage unavailable');
    const db = new Database();
    db.failOpen = true;
    await expect(new IndexedDbSavedCopyDatabase(db).index()).rejects.toThrow('saved storage unavailable');
  });

  it('replaces a partial index only when the invalid version still matches', async () => {
    const db = new Database();
    const store = new IndexedDbSavedCopyDatabase(db);
    await store.index();
    db.stores.get('index')?.set('library', 'partial');
    expect(await store.commit(-1, { version: 0, copies: [] }, new Map(), [])).toBe(true);
  });
});
