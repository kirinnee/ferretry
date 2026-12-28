/**
 * WHEN THIS DEVICE IS IN THE MIDDLE OF SOMETHING THE PERSON IS DOING WITH THEIR VOICE. A call or a dictation that runs says so here
 * (`holdDeviceBusy`, and lets go when it ends), so that a page that would open by itself (a ferret's first item) never opens over it. It is a
 * count of reasons, not a flag: two things at once end one by one.
 *
 * The owner of the thing that runs calls `holdDeviceBusy`; whoever would interrupt it reads `useDeviceBusy`. Nothing else is said here.
 */
import { useSyncExternalStore } from 'react';

const holds = new Map<number, string>();
const listeners = new Set<() => void>();
let next = 1;
let busy = false;

const changed = (): void => {
  const now = holds.size > 0;
  if (now === busy) return;
  busy = now;
  for (const listener of [...listeners]) listener();
};

/** A call or a dictation began: busy until the returned function is called (once; a second call does nothing). */
export function holdDeviceBusy(reason: string): () => void {
  const id = next++;
  holds.set(id, reason);
  changed();
  return () => {
    if (!holds.delete(id)) return;
    changed();
  };
}

/** Whether something is held now (outside a browser too, for a test or a server render). */
export const deviceIsBusy = (): boolean => busy;

/** A suite's clean start: whatever another suite of the same process left running holds nothing any more. */
export const forgetDeviceBusy = (): void => {
  holds.clear();
  changed();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The same, as a hook: a page that is drawn redraws when it changes. */
export const useDeviceBusy = (): boolean => useSyncExternalStore(subscribe, deviceIsBusy, deviceIsBusy);
