/**
 * WHAT THE PAGE OF AN ASK KEEPS OVER THE X, for this page load: the words typed where no composer can take them (a stopped ferret, a
 * machine's own ask), and whether the draft in the composer is a question or the answer. The composer keeps its draft the same way, so a
 * page that is closed and opened again finds the same words meaning the same thing.
 *
 * A kept text can ALSO live in this device's storage (`persist`), so a reload or a page the phone dropped finds a half-filled form again:
 * bounded (a few drafts, each of limited size, the oldest let go), tried safely (storage that is denied, full or damaged is simply not there),
 * and removed as soon as the text is emptied (the round was answered or closed).
 */

import { useCallback, useState } from 'react';

/** Kept beside the device's list of asks, and gone with it. */
const KEPT = new WeakMap<object, Map<string, string>>();
const keptOf = (owner: object): Map<string, string> => {
  const held = KEPT.get(owner) ?? new Map<string, string>();
  KEPT.set(owner, held);
  return held;
};

/** The one browser-storage key of the persisted drafts. */
export const KEPT_STORAGE_KEY = 'fy.agenda.kept';
/** How many drafts are kept on a device, and how long one may be. A draft over the limit is not stored (it stays in memory). */
export const MAX_KEPT = 30;
export const MAX_KEPT_LEN = 32_000;

interface StoredKept {
  readonly format: 1;
  readonly kept: Record<string, { readonly text: string; readonly at: number }>;
}

const browserStorage = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** What the device holds; anything damaged or of another shape is simply nothing. */
const readStored = (): StoredKept => {
  const empty: StoredKept = { format: 1, kept: {} };
  try {
    const raw = browserStorage()?.getItem(KEPT_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as { format?: unknown; kept?: unknown };
    if (parsed.format !== 1 || typeof parsed.kept !== 'object' || parsed.kept === null) return empty;
    const kept: Record<string, { text: string; at: number }> = {};
    for (const [key, entry] of Object.entries(parsed.kept)) {
      const candidate = entry as { text?: unknown; at?: unknown } | null;
      if (typeof candidate?.text === 'string' && candidate.text !== '' && typeof candidate.at === 'number')
        kept[key] = { text: candidate.text, at: candidate.at };
    }
    return { format: 1, kept };
  } catch {
    return empty;
  }
};

/** Puts one text on the device (empty removes it); the oldest beyond the limit go. Never throws. */
const store = (key: string, words: string): void => {
  try {
    const storage = browserStorage();
    if (storage === null) return;
    const held = { ...readStored().kept };
    if (words === '' || words.length > MAX_KEPT_LEN) delete held[key];
    else held[key] = { text: words, at: Date.now() };
    const newest = Object.entries(held)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_KEPT);
    storage.setItem(KEPT_STORAGE_KEY, JSON.stringify({ format: 1, kept: Object.fromEntries(newest) }));
  } catch {
    // Storage that is full or denied: the text stays in memory for this page load, as it always did.
  }
};

/** A text kept under `key`; empty when nothing is. With `persist`, also on this device across a reload. */
export function useKept<T extends string>(
  owner: object,
  key: string,
  options: { readonly persist?: boolean } = {},
): readonly [T | '', (next: (held: T | '') => T | '') => void] {
  const persist = options.persist === true;
  const [value, setValue] = useState(() => {
    const kept = keptOf(owner);
    if (persist && !kept.has(key)) {
      const found = readStored().kept[key]?.text;
      if (found !== undefined) kept.set(key, found);
    }
    return (kept.get(key) ?? '') as T | '';
  });
  const write = useCallback(
    (next: (held: T | '') => T | ''): void => {
      const kept = keptOf(owner);
      const words = next((kept.get(key) ?? '') as T | '');
      if (words === '') kept.delete(key);
      else kept.set(key, words);
      if (persist) store(key, words);
      setValue(words);
    },
    [owner, key, persist],
  );
  return [value, write];
}
