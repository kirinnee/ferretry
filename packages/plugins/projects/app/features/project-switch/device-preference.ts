/** A live device record. Re-read on subscription and before every edit, including after a view was closed. */
import { type KeyValueStore, readRecord, writeRecord } from '@ferretry/app';
import type { z } from 'zod';

export const browserStorage = (): KeyValueStore | null => {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
};

export function devicePreference<T>(schema: z.ZodType<T>, empty: T, storage: () => KeyValueStore | null, key: string) {
  const eventName = `ferretry:projects-change:${key}`;
  let held = empty;
  let read = false;
  let memoryOnly = false;
  const refresh = (): T => {
    const port = storage();
    if (port === null || memoryOnly) return held;
    try {
      // Detect refused reads separately from an absent or damaged record, which really means empty.
      const raw = port.getItem(key);
      const next = readRecord({ ...port, getItem: () => raw }, key, schema) ?? empty;
      if (JSON.stringify(next) !== JSON.stringify(held)) held = next;
    } catch {
      // Keep this page's last good value when browser storage is unavailable.
    }
    return held;
  };
  const snapshot = (): T => {
    if (!read) {
      read = true;
      refresh();
    }
    return held;
  };
  const subscribe = (changed: () => void): (() => void) => {
    refresh();
    read = true;
    const onChange = (): void => {
      refresh();
      changed();
    };
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === key) onChange();
    };
    window.addEventListener(eventName, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(eventName, onChange);
      window.removeEventListener('storage', onStorage);
    };
  };
  const update = (edit: (value: T) => T): void => {
    held = edit(refresh());
    read = true;
    memoryOnly = !writeRecord(storage(), key, held);
    window.dispatchEvent(new Event(eventName));
  };
  return { snapshot, subscribe, update };
}
