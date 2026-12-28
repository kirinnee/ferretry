/**
 * WHICH CONFIG FILES OF A MACHINE WAIT FOR THE PERSON'S OK, and the Request that decides each. The kernel's held-change source
 * (mounted once per paired machine) reads it anyway, so it says it here, and a page that saves into such a file draws
 * `<WaitsForYourOk>` and reads nothing itself. Only file names and Request names pass here, never what a change says.
 */
import { useSyncExternalStore } from 'react';

/** A held file, and the name of its Request as `openRequest` takes it: its ask, or its card's key when it has none. */
export type HeldFiles = ReadonlyMap<string, string>;

const NONE: HeldFiles = new Map();
const held = new Map<string, HeldFiles>();
const listeners = new Set<() => void>();

const same = (one: HeldFiles, other: HeldFiles): boolean =>
  one.size === other.size && [...one].every(([file, ask]) => other.get(file) === ask);

/** For the kernel's held-change source only: what `daemon` holds right now. Empty when that source goes or could not read it. */
export function publishHeldFiles(daemon: string, files: HeldFiles): void {
  if (same(held.get(daemon) ?? NONE, files)) return;
  if (files.size === 0) held.delete(daemon);
  else held.set(daemon, files);
  for (const listener of [...listeners]) listener();
}

/** The Request that decides `file` on `daemon`, or `undefined` while nothing of that file waits. Read again whenever it changes. */
export function useHeldFile(daemon: string | undefined, file: string): string | undefined {
  const read = (): string | undefined => (daemon === undefined ? undefined : held.get(daemon)?.get(file));
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    read,
  );
}
