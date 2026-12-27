/**
 * WHAT THE PAGE OF AN ASK KEEPS OVER THE X, for this page load: the words typed where no composer can take them (a stopped ferret, a
 * machine's own ask), and whether the draft in the composer is a question or the answer. The composer keeps its draft the same way, so a
 * page that is closed and opened again finds the same words meaning the same thing.
 *
 * A kept text can ALSO live in this device's storage (`persist`), so a reload or a page the phone dropped finds a half-filled form again.
 * It is ONE entry per kept text, bounded (a few entries, none older than 14 days, each of limited size), tried safely (storage that is
 * denied, full or damaged is simply not there), written a moment after the typing stops (never at every key), and removed by
 * {@link forgetKept} the moment the machine has taken the answer, or with the machine ({@link forgetKeptFor}).
 */

import { useCallback, useEffect, useState } from 'react';
import { localKey } from '../shell.ts';

/** Kept beside the device's list of asks, and gone with it. */
const KEPT = new WeakMap<object, Map<string, string>>();
const keptOf = (owner: object): Map<string, string> => {
  const held = KEPT.get(owner) ?? new Map<string, string>();
  KEPT.set(owner, held);
  return held;
};

/** The one browser-storage key of the persisted drafts. */
export const KEPT_STORAGE_KEY = localKey('agenda', 'kept');
/** How many entries a device keeps, how long one may be, and how long an entry lives. */
const MAX_KEPT = 30;
const MAX_KEPT_LEN = 32_000;
const MAX_AGE_MS = 14 * 24 * 3_600_000;
/** How long after the last key the entry is written. */
const WRITE_AFTER_MS = 400;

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

/** What the device holds, without what is too old; anything damaged or of another shape is simply nothing. */
const readStored = (now = Date.now()): StoredKept => {
  const empty: StoredKept = { format: 1, kept: {} };
  try {
    const raw = browserStorage()?.getItem(KEPT_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as { format?: unknown; kept?: unknown };
    if (parsed.format !== 1 || typeof parsed.kept !== 'object' || parsed.kept === null) return empty;
    const kept: Record<string, { text: string; at: number }> = {};
    for (const [key, entry] of Object.entries(parsed.kept)) {
      const candidate = entry as { text?: unknown; at?: unknown } | null;
      if (
        typeof candidate?.text === 'string' &&
        candidate.text !== '' &&
        typeof candidate.at === 'number' &&
        now - candidate.at <= MAX_AGE_MS
      )
        kept[key] = { text: candidate.text, at: candidate.at };
    }
    return { format: 1, kept };
  } catch {
    return empty;
  }
};

/** What waits to be written: a key and its words (empty removes). */
const waiting = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Writes everything that waits in one go; the oldest beyond the limit go. Never throws. */
export const flushKept = (): void => {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  if (waiting.size === 0) return;
  const batch = [...waiting];
  waiting.clear();
  try {
    const storage = browserStorage();
    if (storage === null) return;
    const held = { ...readStored().kept };
    const now = Date.now();
    for (const [key, words] of batch) {
      if (words === '') delete held[key];
      else if (words.length <= MAX_KEPT_LEN) held[key] = { text: words, at: now };
      // A text over the limit is left out: what was stored before stays as it was.
    }
    const newest = Object.entries(held)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_KEPT);
    storage.setItem(KEPT_STORAGE_KEY, JSON.stringify({ format: 1, kept: Object.fromEntries(newest) }));
  } catch {
    // Storage that is full or denied: the text stays in memory for this page load, as it always did.
  }
};

let listening = false;
/** A page that is hidden or closed writes what waits at once: the phone may drop it right after. Registered on the first write. */
const listen = (): void => {
  if (listening || typeof globalThis.addEventListener !== 'function') return;
  listening = true;
  globalThis.addEventListener('pagehide', flushKept);
  globalThis.addEventListener('visibilitychange', () => {
    if (globalThis.document?.visibilityState === 'hidden') flushKept();
  });
};

const store = (key: string, words: string): void => {
  listen();
  waiting.set(key, words);
  if (timer === undefined) timer = setTimeout(flushKept, WRITE_AFTER_MS);
};

/** What is kept under `key` right now (this page load, what waits to be written, or the device), without starting to keep anything. */
export const peekKept = (owner: object, key: string): string =>
  keptOf(owner).get(key) ?? waiting.get(key) ?? readStored().kept[key]?.text ?? '';

/** Puts words back under `key` (an Undo of {@link forgetKept}): in memory and on the device, as if they had never been forgotten. */
export const putKept = (owner: object, key: string, words: string): void => {
  if (words === '') return;
  keptOf(owner).set(key, words);
  store(key, words);
  flushKept();
};

/** Whether a text is short enough for the device: a longer one lives only as long as the page. */
export const fitsKept = (words: string): boolean => words.length <= MAX_KEPT_LEN;

/** Who draws a kept text now, to be told when something else rewrites it. */
const drawers = new WeakMap<object, Map<string, Set<(words: string) => void>>>();

/** Rewrites the text under `key` from outside the box it stands in: in memory, on the device, and in everything that draws it. */
export const rewriteKept = (owner: object, key: string, words: string): void => {
  if (words === '') forgetKept(owner, key);
  else putKept(owner, key, words);
  for (const draw of drawers.get(owner)?.get(key) ?? []) draw(words);
};

/** A text kept under `key`, wherever it was kept: gone from memory and from the device now (the machine has taken the answer). */
export const forgetKept = (owner: object, key: string): void => {
  keptOf(owner).delete(key);
  waiting.set(key, '');
  flushKept();
};

/** Every kept text of one machine (the keys start with its id and a slash) leaves this device, as the message box's drafts do. */
export const forgetKeptFor = (daemon: string): void => {
  const prefix = `${daemon}/`;
  for (const key of [...waiting.keys()]) if (key.startsWith(prefix)) waiting.delete(key);
  try {
    const storage = browserStorage();
    if (storage === null) return;
    const held = Object.fromEntries(Object.entries(readStored().kept).filter(([key]) => !key.startsWith(prefix)));
    storage.setItem(KEPT_STORAGE_KEY, JSON.stringify({ format: 1, kept: held }));
  } catch {
    // Nothing to remove where storage is denied.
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
      const found = waiting.get(key) ?? readStored().kept[key]?.text;
      if (found !== undefined && found !== '') kept.set(key, found);
    }
    return (kept.get(key) ?? '') as T | '';
  });
  useEffect(() => {
    const keys = drawers.get(owner) ?? new Map<string, Set<(words: string) => void>>();
    drawers.set(owner, keys);
    const draw = (words: string): void => setValue(words as T | '');
    const drawn = keys.get(key) ?? new Set();
    keys.set(key, drawn.add(draw));
    return () => {
      drawn.delete(draw);
      if (drawn.size === 0) keys.delete(key);
    };
  }, [owner, key]);
  const write = useCallback(
    (next: (held: T | '') => T | ''): void => {
      const kept = keptOf(owner);
      const had = (kept.get(key) ?? '') as T | '';
      const words = next(had);
      if (words === '') kept.delete(key);
      else kept.set(key, words);
      // Nothing new is nothing to write: a page that empties an empty box arms no timer. An empty one still clears what the device holds.
      if (persist && (words !== had || (words === '' && peekKept(owner, key) !== ''))) store(key, words);
      setValue(words);
    },
    [owner, key, persist],
  );
  return [value, write];
}
