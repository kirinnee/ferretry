/**
 * WHICH CONFIG FILES OF A MACHINE WAIT FOR THE PERSON'S OK, and the Request that decides each. The kernel's held-change source
 * (mounted once per paired machine) reads it anyway, so it says it here, and a page that saves into such a file draws
 * `<WaitsForYourOk>` and reads nothing itself. Only file names and Request names pass here, never what a change says.
 *
 * A machine nobody has said anything about is NOT KNOWN, which is not the same as "nothing waits": a page may only take a change for
 * decided when the machine itself no longer lists it.
 */
import { useSyncExternalStore } from 'react';

/** A held file, and the name of its Request as `openRequest` takes it: its ask, or its card's key when it has none. */
export type HeldFiles = ReadonlyMap<string, string>;

const said = new Map<string, HeldFiles>();
const listeners = new Set<() => void>();

const same = (one: HeldFiles | undefined, other: HeldFiles | undefined): boolean =>
  one === other ||
  (one !== undefined &&
    other !== undefined &&
    one.size === other.size &&
    [...one].every(([file, ask]) => other.get(file) === ask));

/** For the kernel's held-change source only: what `daemon` answered that it holds now; `undefined` once nobody reads it any more. */
export function publishHeldFiles(daemon: string, files: HeldFiles | undefined): void {
  if (same(said.get(daemon), files)) return;
  if (files === undefined) said.delete(daemon);
  else said.set(daemon, files);
  for (const listener of [...listeners]) listener();
}

/** The Request that decides `file` on `daemon`; `null` when the machine says nothing of it waits; `undefined` when that is not known. */
export function useHeldFile(daemon: string | undefined, file: string): string | null | undefined {
  const read = (): string | null | undefined => {
    const files = daemon === undefined ? undefined : said.get(daemon);
    return files === undefined ? undefined : (files.get(file) ?? null);
  };
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    read,
  );
}
