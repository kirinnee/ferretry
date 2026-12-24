import { MachineOfflineLine, useMachineAway } from '@ferretry/app';
import type { ReactNode } from 'react';

/** What the list says when its machine has not answered for 3 s and no rows were saved: no wheel, one way out. */
const listOfflineWords = (machine: string): string =>
  `${machine} is offline. The ferret list can’t be read until it is back.`;

/**
 * The list is never a wheel that turns for ever (owner, OB-S2: "never blank: the cached list at once, else 'Reading ferrets…', else
 * error + a way out"). While the list waits for its FIRST read and the machine has been away for 3 s, this is what it draws instead
 * of the wait; `null` otherwise, so saved rows and a healthy start are never touched.
 */
export function useListOffline(daemon: string | undefined, waiting: boolean): ReactNode {
  const away = useMachineAway(daemon ?? '');
  return waiting && away && daemon !== undefined ? (
    <MachineOfflineLine daemon={daemon} away words={listOfflineWords} />
  ) : null;
}
