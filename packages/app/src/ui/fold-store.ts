/**
 * THE FOLDING MEMORY OF ONE PAGE, kept on this device (never on a daemon, never per ferret): which sections are open and which are
 * hidden. One store per page name, shaped for `useSyncExternalStore`; a snapshot is the same object until something changes. A
 * browser that refuses storage keeps the choices for the visit and never throws.
 */
import { z } from 'zod';
import { localKey } from '../storage/names.ts';
import { type KeyValueStore, readRecord, writeRecord } from '../storage/records.ts';
import { type FoldMemory, foldsFromStored, foldsToStored } from './fold-model.ts';

const StoredSchema = z.strictObject({
  open: z.array(z.string()).optional(),
  hidden: z.array(z.string()).optional(),
});

/** The browser's local storage, or `null` where the browser refuses to hand it out. */
const deviceStorage = (): KeyValueStore | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

export interface FoldStore {
  readonly key: string;
  readonly read: () => FoldMemory;
  /** Replaces the memory with what `change` makes of it, and stores it. Nothing is stored when nothing changed. */
  readonly update: (change: (memory: FoldMemory) => FoldMemory) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** A page name is kebab-case words, like any storage name (`usage-time`). */
export function createFoldStore(page: string, storage: () => KeyValueStore | null = deviceStorage): FoldStore {
  const key = localKey('app', 'folds', page);
  const listeners = new Set<() => void>();
  let loaded: FoldMemory | undefined;
  const read = (): FoldMemory => {
    loaded ??= foldsFromStored(readRecord(storage(), key, StoredSchema));
    return loaded;
  };
  const update = (change: (memory: FoldMemory) => FoldMemory): void => {
    const before = read();
    const after = change(before);
    if (after === before) return;
    loaded = after;
    writeRecord(storage(), key, foldsToStored(after));
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    // Another tab of this device folded something: read storage again.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== key) return;
      loaded = undefined;
      listener();
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
  };
  return { key, read, update, subscribe };
}

const stores = new Map<string, FoldStore>();

/** The one store of a page on this device. */
export function foldStore(page: string): FoldStore {
  let store = stores.get(page);
  if (store === undefined) {
    store = createFoldStore(page);
    stores.set(page, store);
  }
  return store;
}

/** Forgets every store held in memory, so the next read goes to storage (a new visit, in a test). */
export const forgetFoldStores = (): void => stores.clear();
