/**
 * THE WAY OUT OF A REQUEST'S PAGE. A Request with no card of its own (a command to allow, a held setting, a paid call) is read and answered on
 * the item page, but it is no agenda item: the page goes back to the page it was opened over, else to the Inbox, where its group stands first.
 */

import { useMemo } from 'react';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import { useCloseOverlay, useRouter } from '../shell.ts';

export function useRequestWay(daemon: string): { readonly leave: () => void; readonly label: string } {
  const { navigate } = useRouter();
  const links = useAgendaLinks();
  const closeOverlay = useCloseOverlay();
  return useMemo(
    () =>
      closeOverlay === undefined
        ? { leave: () => navigate(links.agenda(daemon), { replace: true }), label: 'Back to the inbox' }
        : { leave: closeOverlay, label: 'Close' },
    [closeOverlay, navigate, links, daemon],
  );
}
