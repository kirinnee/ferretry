/**
 * A COMPUTER THAT IS AWAY FOR ITS OWN UPDATE is not one that does not answer: the line at the top tells of the update already, with the seconds in which nothing
 * answers. The bar with "Try again" and "Remove this computer" stays away until the update takes longer than it ever did; it would push that line down and up again.
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';

const away = new Map<string, number>();
const listeners = new Set<() => void>();
const add = (daemon: string, by: 1 | -1): void => {
  const lines = (away.get(daemon) ?? 0) + by;
  if (lines === 0) away.delete(daemon);
  else away.set(daemon, lines);
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** A line on the page tells of this computer's update while `tells`. */
export function useTellsOfUpdate(daemon: string, tells: boolean): void {
  useLayoutEffect(() => {
    if (!tells) return undefined;
    add(daemon, 1);
    return () => add(daemon, -1);
  }, [daemon, tells]);
}

export function useIsAwayForUpdate(daemon: string): boolean {
  const read = (): boolean => away.has(daemon);
  return useSyncExternalStore(subscribe, read, read);
}
