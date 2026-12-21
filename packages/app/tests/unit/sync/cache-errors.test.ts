import { expect, test } from 'bun:test';
import { HeldStores } from '../../../src/storage/held-store.ts';
import { IndexedDbSyncCache } from '../../../src/sync/cache.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';

/** The browser can fail opening storage or a readonly request before any row can be read. */
function failingFactory(stage: 'open' | 'read', error: Error | null): IDBFactory {
  const request = <T>(result: T, fail: boolean): IDBRequest<T> => {
    const pending = {
      result,
      error,
      onsuccess: undefined as (() => void) | undefined,
      onerror: undefined as (() => void) | undefined,
    };
    queueMicrotask(() => {
      if (fail) pending.onerror?.();
      else pending.onsuccess?.();
    });
    return pending as unknown as IDBRequest<T>;
  };
  const database = {
    transaction: () => ({ objectStore: () => ({ index: () => ({ getAll: () => request([], true) }) }) }),
  };
  return { open: () => request(database, stage === 'open') } as unknown as IDBFactory;
}

for (const stage of ['open', 'read'] as const) {
  test.each([new Error('invented browser storage failure'), null])(
    `a failed IndexedDB ${stage} rejects with the browser error or a useful fallback: %s`,
    async error => {
      const stores = new HeldStores(new MemoryHeldBacking(), () => 1);
      const cache = new IndexedDbSyncCache(failingFactory(stage, error), daemon => stores.for(daemon));
      await expect(cache.load('machine')).rejects.toThrow(
        error?.message ?? `indexedDB ${stage === 'open' ? 'open' : 'request'} failed`,
      );
    },
  );
}
