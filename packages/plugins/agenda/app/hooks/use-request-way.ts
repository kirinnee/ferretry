/**
 * THE WAY OUT OF A REQUEST'S PAGE. A Request with no card of its own (a command to allow, a held setting, a paid call) is read and answered on
 * the item page, but it is no agenda item: the page goes back to the Inbox when it was opened from there (one real step, as for an item: the
 * Inbox is itself drawn over a page, so closing everything would skip it), to the page it was opened over, else to the Inbox.
 */

import { useMemo } from 'react';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import { placeFromSearch, placeHref } from '../lib/places.ts';
import { useCloseOverlay, useRouter } from '../shell.ts';

export function useRequestWay(daemon: string): { readonly leave: () => void; readonly label: string } {
  const { navigate, back, previousPath } = useRouter();
  const links = useAgendaLinks();
  const closeOverlay = useCloseOverlay();
  return useMemo(() => {
    const inbox = links.agenda(daemon);
    if (closeOverlay === undefined)
      return { leave: () => navigate(inbox, { replace: true }), label: 'Back to the inbox' };
    if (previousPath === inbox)
      return {
        leave: () => back(placeHref(inbox, placeFromSearch(window.location.search))),
        label: 'Back to the inbox',
      };
    return { leave: closeOverlay, label: 'Close' };
  }, [closeOverlay, navigate, back, previousPath, links, daemon]);
}
