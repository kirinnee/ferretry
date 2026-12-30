import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { WayShut } from '../connect/way-shut.ts';
import { useOptionalShell } from './context.tsx';

const noSubscription = (): (() => void) => () => undefined;

/**
 * Whether the way THIS DEVICE chose to reach the computer is the thing that is shut (`connect/way-shut.ts`): the fact
 * every "offline" line asks before it says the computer is gone. `undefined` with no shell, no Connections, a computer
 * that is really off, or nothing measured yet.
 */
export function useWayShut(daemon: string | undefined): WayShut | undefined {
  const source = useOptionalShell()?.runtime.wayShut;
  const subscribe = useCallback(
    (listener: () => void) =>
      source === undefined || daemon === undefined ? noSubscription() : source.subscribe(daemon, listener),
    [source, daemon],
  );
  const read = useCallback(
    () => (source === undefined || daemon === undefined ? undefined : source.of(daemon)),
    [source, daemon],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** While a line of the shell says the way is shut for this computer, the plugin's own line for it stands down. */
export function useWayShutClaim(daemon: string | undefined, on: boolean): void {
  const source = useOptionalShell()?.runtime.wayShut;
  useEffect(
    () => (on && source !== undefined && daemon !== undefined ? source.claim(daemon) : undefined),
    [source, daemon, on],
  );
}
