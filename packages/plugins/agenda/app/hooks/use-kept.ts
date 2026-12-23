/**
 * WHAT THE PAGE OF AN ASK KEEPS OVER THE X, for this page load: the words typed where no composer can take them (a stopped ferret, a
 * machine's own ask), and whether the draft in the composer is a question or the answer. The composer keeps its draft the same way, so a
 * page that is closed and opened again finds the same words meaning the same thing.
 */

import { useCallback, useState } from 'react';

/** Kept beside the device's list of asks, and gone with it. */
const KEPT = new WeakMap<object, Map<string, string>>();
const keptOf = (owner: object): Map<string, string> => {
  const held = KEPT.get(owner) ?? new Map<string, string>();
  KEPT.set(owner, held);
  return held;
};

/** Writes a kept text from outside its page (the deck puts words back for a card that is not drawn right now). */
export const keepText = (owner: object, key: string, words: string): void => {
  const kept = keptOf(owner);
  if (words === '') kept.delete(key);
  else kept.set(key, words);
};

/** What is kept under `key` right now (the deck puts words back and reads them again in its tests). */
export const peekText = (owner: object, key: string): string => keptOf(owner).get(key) ?? '';

/** A text kept under `key`; empty when nothing is. */
export function useKept<T extends string>(
  owner: object,
  key: string,
): readonly [T | '', (next: (held: T | '') => T | '') => void] {
  const [value, setValue] = useState(() => (keptOf(owner).get(key) ?? '') as T | '');
  const write = useCallback(
    (next: (held: T | '') => T | ''): void => {
      const kept = keptOf(owner);
      const words = next((kept.get(key) ?? '') as T | '');
      if (words === '') kept.delete(key);
      else kept.set(key, words);
      setValue(words);
    },
    [owner, key],
  );
  return [value, write];
}
