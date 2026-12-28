import { useSyncExternalStore } from 'react';
import { type OpenThings, openThings, subscribeOpenThings } from './open-things.ts';

/** What this ferret has open beside its chat on this machine. */
export function useOpenThings(daemon: string | undefined, ferret: string | undefined): OpenThings {
  const read = (): OpenThings => openThings(daemon, ferret);
  return useSyncExternalStore(subscribeOpenThings, read, read);
}
