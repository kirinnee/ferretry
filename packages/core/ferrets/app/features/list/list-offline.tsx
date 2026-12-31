import { MachineOfflineLine, useMachineAway } from '@ferretry/app';
import type { ReactNode } from 'react';

/** What the list says when its machine has not answered for 3 s and no rows were saved: no wheel, one way out. */
const listOfflineWords = (machine: string): string =>
  `${machine} is offline. The ferret list can’t be read until it is back.`;

/**
 * The list is never a wheel that turns for ever (something is always shown: the saved list at once, else a line that says it is being read, else
 * an error and a way out). While the list waits for its FIRST read and the machine has been away for 3 s, this is what it draws instead
 * of the wait; `null` otherwise, so saved rows and a healthy start are never touched.
 */
export function useListOffline(daemon: string | undefined, waiting: boolean): ReactNode {
  const away = useMachineAway(daemon ?? '');
  // `fy-sbar__empty` is the list's own inner space for its empty and failed lines: the sentence lines up with the rows and the Find box.
  return waiting && away && daemon !== undefined ? (
    <div className="fy-sbar__empty">
      <MachineOfflineLine daemon={daemon} away words={listOfflineWords} />
    </div>
  ) : null;
}
