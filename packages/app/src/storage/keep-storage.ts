/**
 * ASK THE BROWSER TO KEEP THIS ORIGIN'S STORAGE (`navigator.storage.persist()`).
 *
 * Without it the machine list (`fy:app:daemons`) and the device keys (IndexedDB `fy-access`) are best-effort and a
 * browser under storage pressure may evict them, so a paired device silently loses its pairings. We ask when the
 * device holds something worth keeping: at start when a machine is stored (here), and right after a pairing (Access,
 * through {@link storageWarningAfterPairing}, which also says whether the person should be told).
 *
 * It is a request, never a gate: no prompt of ours, no waiting, no throwing. A browser that lacks the API, refuses, or
 * rejects changes nothing, and nothing is recorded. What `persist()` answers is NEVER shown to the person: a plain
 * tab is often answered `false` and its data is still normally kept.
 */
import type { DaemonListSnapshot } from '../daemons/daemon-list.ts';
import type { KeyValueStore } from './records.ts';

/** The one piece of `navigator` this reads. */
export interface StorageNavigator {
  readonly storage?: { readonly persist?: () => Promise<boolean> } | undefined;
}

/**
 * Asks the browser to keep the storage and answers what it said: `true` kept, `false` refused, `undefined` unknown (no
 * such API, or it threw or rejected). Never rejects and never throws.
 */
export async function keepStorage(navigator: StorageNavigator): Promise<boolean | undefined> {
  try {
    const answer = await navigator.storage?.persist?.();
    return typeof answer === 'boolean' ? answer : undefined;
  } catch {
    return undefined;
  }
}

/** Asks once at start when the device already holds a pairing; nothing to keep yet means nothing to ask. */
export function keepStorageAtStart(list: { snapshot(): DaemonListSnapshot }, navigator: StorageNavigator): void {
  if (list.snapshot().daemons.length > 0) void keepStorage(navigator);
}

/** The stores a pairing lives in. A browser that refuses one reads as `null`/`undefined` (the app then runs memory-only). */
export interface StorageProbe {
  readonly storage: KeyValueStore | null | undefined;
  readonly indexedDB: unknown;
}

/** Whether the browser refuses storage: localStorage missing or throwing on a write, or no IndexedDB. */
export function storageRefused(probe: StorageProbe): boolean {
  if (probe.indexedDB === null || probe.indexedDB === undefined) return true;
  const store = probe.storage;
  if (store === null || store === undefined) return true;
  try {
    const key = 'fy:app:storage-probe';
    store.setItem(key, '1');
    store.removeItem(key);
    return false;
  } catch {
    return true;
  }
}

/** What this page's browser offers, each read guarded: a refused store can throw on the property itself. */
export function browserStorageProbe(scope: typeof globalThis = globalThis): StorageProbe {
  const read = <T>(get: () => T): T | undefined => {
    try {
      return get();
    } catch {
      return undefined;
    }
  };
  return { storage: read(() => scope.localStorage), indexedDB: read(() => scope.indexedDB) };
}

/**
 * Right after a pairing: asks the browser, silently, to keep the storage, and says whether the person should be told
 * this browser will not remember the pairing — ONLY when storage is truly unavailable (no localStorage or IndexedDB,
 * or a write throws, so the app runs memory-only). What `persist()` answers, `false` included, never changes the
 * answer and is never waited on. Resolves, never rejects; the caller never waits on it to pair.
 */
export function storageWarningAfterPairing(
  navigator: StorageNavigator,
  probe: StorageProbe = browserStorageProbe(),
): Promise<boolean> {
  void keepStorage(navigator);
  return Promise.resolve(storageRefused(probe));
}
