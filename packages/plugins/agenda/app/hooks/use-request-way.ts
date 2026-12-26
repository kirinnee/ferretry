/**
 * THE WAY OUT OF A REQUEST'S PAGE. A Request with no card of its own (a command to allow, a held setting, a paid call) is read and answered on
 * the item page, but it is no agenda item: the page goes back to the page it was opened over, else to the core Requests page.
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
        ? { leave: () => navigate(links.requests(daemon), { replace: true }), label: 'Back to the requests' }
        : { leave: closeOverlay, label: 'Close' },
    [closeOverlay, navigate, links, daemon],
  );
}
