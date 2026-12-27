import { useSyncExternalStore } from 'react';
import type { PullAddress } from '../../lib/client.ts';
import { openedByPress, parseAddress, snapshotOpenPull, subscribeOpenPull } from './open-pr.ts';

/** The open pull request of this ferret on this machine (`undefined` when none), and whether a press of this visit opened it. */
export function useOpenPull(
  daemon: string | undefined,
  ferret: string | undefined,
): { readonly address: PullAddress | undefined; readonly byPress: boolean } {
  const text = useSyncExternalStore(
    subscribeOpenPull,
    () => snapshotOpenPull(daemon, ferret),
    () => null,
  );
  const address = parseAddress(text === 'null' ? null : text);
  return { address, byPress: address !== undefined && openedByPress(daemon, ferret) };
}
