/**
 * WHAT A VISIT OF A PAGE LEFT: a page drawn anew on Back (a phone comes back from a task's own page) stands as the reader left it: the tab, the
 * ticks, the page of a topic. Kept in memory under the history entry, so only Back and Forward find it and a new visit starts as ever; a reload
 * forgets it.
 */
import { useEffect, useRef, useState } from 'react';
import { useOptionalRouter } from '../router/router.tsx';

/** How many things are kept; the oldest goes first. */
const KEPT = 200;
const kept = new Map<string, unknown>();
const keyOf = (entry: string, name: string): string => `${entry}\n${name}`;

/** What this visit left under the name; undefined where it left nothing. */
export const leftBy = (entry: string, name: string): unknown => kept.get(keyOf(entry, name));

/** Keeps a thing for this visit; `undefined` forgets it. */
export const leaveFor = (entry: string, name: string, value: unknown): void => {
  const key = keyOf(entry, name);
  kept.delete(key);
  if (value === undefined) return;
  kept.set(key, value);
  const oldest = kept.keys().next();
  if (kept.size > KEPT && oldest.done !== true) kept.delete(oldest.value);
};

/** A `useState` whose value is there again when the reader comes back to this visit of the page. Name it for the thing and whose it is. */
export function useVisitState<T>(name: string, initial: () => T): readonly [T, (next: T | ((held: T) => T)) => void] {
  const entry = useOptionalRouter()?.entryKey ?? '';
  const [value, setValue] = useState<T>(() => {
    const left = entry === '' ? undefined : leftBy(entry, name);
    return left === undefined ? initial() : (left as T);
  });
  const first = useRef(value);
  useEffect(() => {
    // Nothing was changed on this visit: nothing to keep.
    if (entry === '' || (Object.is(value, first.current) && leftBy(entry, name) === undefined)) return;
    leaveFor(entry, name, value);
  }, [entry, name, value]);
  return [value, setValue];
}
