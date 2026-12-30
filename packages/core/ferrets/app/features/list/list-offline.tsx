import { MachineOfflineLine, useMachineAway } from '@ferretry/app';
import type { ReactNode } from 'react';

/** What the list says when its machine has not answered for 3 s and no rows were saved: no wheel, one way out. */
const listOfflineWords = (machine: string): string =>
  `${machine} is offline. The ferret list can’t be read until it is back.`;

/** What the list adds when only the way this device chose gets no answer: the machine may be on, and the rows follow it. */
const LIST_SHUT_TAIL = ' Its ferrets show when it answers.';

/**
 * The list is never a wheel that turns for ever (owner, OB-S2: "never blank: the cached list at once, else 'Reading ferrets…', else
 * error + a way out"). While the list waits for its FIRST read and the machine has been away for 3 s, this is what it draws instead
 * of the wait; `null` otherwise, so saved rows and a healthy start are never touched.
 */
export function useListOffline(daemon: string | undefined, waiting: boolean): ReactNode {
  const away = useMachineAway(daemon ?? '');
  return waiting && away && daemon !== undefined ? <ListOfflineLine daemon={daemon} /> : null;
}

/** The line itself, for a machine already known to be away. */
export function ListOfflineLine({ daemon }: { readonly daemon: string }) {
  // `fy-sbar__empty` is the list's own inner space for its empty and failed lines: the sentence lines up with the rows and the Find box.
  return (
    <div className="fy-sbar__empty">
      <MachineOfflineLine daemon={daemon} away words={listOfflineWords} shutTail={LIST_SHUT_TAIL} />
    </div>
  );
}
