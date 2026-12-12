/**
 * This device's link mode (`saver` = high performance mode), read through Connections' read-only port. The port follows what
 * Connections publishes, so a document with no Connections hears `normal` and never a change.
 */
import { useSyncExternalStore } from 'react';
import { type LinkMode, linkModePort } from '@ferretry/plugin-connections/contract';

const read = (): LinkMode => linkModePort().linkMode();

export function useLinkMode(): LinkMode {
  return useSyncExternalStore(linkModePort().subscribe, read, () => 'normal');
}
