/**
 * "FORK INTO A NEW FERRET…" IN THE FERRET'S ACTIONS ▾ MENU (`panels['fork-row']`, slot `ferrets.actions-row`). Conversation
 * owns the fork (its route, its message selection, its attachments), so the row is Conversation's too. The panel draws
 * nothing of its own: it offers the row while this connection may change the ferret and may fork on this machine, takes it
 * back when it may not, and opens the fork dialog from `run` — the same form a message's "Fork from here…" opens, at the
 * latest message. The dialog is drawn on the host's floating surface (the page), because the menu it was opened from is put
 * away by the run. A form that cannot be fetched is said in the menu's toast, not drawn.
 */

import { type ActionsRowOffer, isActionsRowSlotProps } from '@ferretry/core-ferrets/contract';
import { Floating } from '@ferretry/app/ui';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { LazyForkDialog, useForkControl } from '../fork/fork-control.ts';

export const FORK_ROW_ID = 'fork';

const rowOf = (run: () => Promise<void>, unavailable: string | undefined): ActionsRowOffer => ({
  kind: 'run',
  id: FORK_ROW_ID,
  label: 'Fork into a new ferret…',
  group: 'ferret',
  order: 25,
  ...(unavailable === undefined ? {} : { unavailable }),
  run,
});

/** What the menu's toast says when the form's chunk cannot be fetched (with no toast, the alert line adds "Fork into a new ferret failed:"). */
export const FORK_CHUNK_FAILED = 'Could not load the fork form. Reload this page, then try again.';

/**
 * Fetches the form before the row says it is open, and whether it came. This row is run from Options, which is reachable from
 * every phone tab, so a failure is not drawn into a chat that may be behind another tab: it goes to the menu's own toast
 * (`notify`: on screen on every tab, over no panel control, gone by itself). A host with no toast gets it as the run's failure,
 * which the menu says in its alert line.
 */
const fetchForm = async (notify: ((sentence: string) => void) | undefined): Promise<boolean> => {
  try {
    await LazyForkDialog.preload();
    return true;
  } catch (reason) {
    console.warn('ferretry: the fork form failed to load', reason);
    if (notify === undefined) throw new Error(FORK_CHUNK_FAILED);
    notify(FORK_CHUNK_FAILED);
    return false;
  }
};

export function ForkRowPanel(props: PanelProps): ReactNode {
  const slot = isActionsRowSlotProps(props) ? props : null;
  const ferret = slot?.ferret;
  const offer = slot?.offer;
  const notify = slot?.notify;
  const allowed = slot?.canControl === true;
  const control = useForkControl();
  const [open, setOpen] = useState(false);
  const offered = allowed && control.shown;
  const unavailable = control.enabled ? undefined : (control.note ?? 'This device may not fork on this machine.');

  useEffect(() => {
    if (offer === undefined) return;
    if (!offered) {
      offer(FORK_ROW_ID, null);
      return;
    }
    offer(
      FORK_ROW_ID,
      rowOf(async () => {
        if (await fetchForm(notify)) setOpen(true);
      }, unavailable),
    );
    return () => offer(FORK_ROW_ID, null);
  }, [offer, offered, unavailable, notify]);

  // Drawn through `Floating`: running the row puts the Options menu away, and a dialog (or its "could not load" line) left
  // inside that menu's surface would be mounted but hidden with it.
  return open && offered && ferret !== undefined ? (
    <Floating>
      <LazyForkDialog ferret={ferret} onClose={() => setOpen(false)} />
    </Floating>
  ) : null;
}
