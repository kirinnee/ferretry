/**
 * WHAT THE APP SAYS WHEN THE DAEMON SAYS A BROWSER PAGE CHANGED: the one place that decides quiet or loud. Pure over its inputs (the
 * announce function and the ledger are the app's own), so a test drives the real decisions with a recording announce.
 *
 *  - `opened` (the agent tool's page): QUIET: nothing switches or takes the focus, the tab carries "new", the row is marked.
 *  - a question asked ON OPEN (`opened` and `asked` for the page within seconds, in either order): LOUD, the page comes to the front.
 *  - `asked` on a page opened long ago: nothing, as before (the tab says "needs you").
 *  - `closed`: when it was the last new page, the row's mark is taken back.
 */

import type { PanelRevealEvent } from '@ferretry/app';
import { askOnOpen } from './ask-on-open.ts';
import { noteGone, noteOpened } from './unseen-pages.ts';

/** The Browser panel's key (`plugin.id`), as the ferret page's workspace names it. */
export const BROWSER_PANEL = 'browsers.browser';

export interface PageChange {
  readonly ferret: string;
  readonly page: string;
  readonly change: string;
}

export function pageAnnouncements(
  daemon: string,
  announce: (event: PanelRevealEvent) => void,
  asks = askOnOpen(),
): (event: PageChange) => void {
  const loud = (event: PageChange): void =>
    announce({ daemon, ferret: event.ferret, panel: BROWSER_PANEL, page: event.page });
  return event => {
    if (event.change === 'opened') {
      const fresh = noteOpened(daemon, event.ferret, event.page);
      if (asks.opened(event.ferret, event.page)) {
        loud(event);
        return;
      }
      // A page this screen has already shown is not new: marking the row for it would leave a mark nothing can clear.
      if (!fresh) return;
      announce({ daemon, ferret: event.ferret, panel: BROWSER_PANEL, page: event.page, quiet: true });
      return;
    }
    if (event.change === 'asked') {
      if (asks.asked(event.ferret, event.page)) loud(event);
      return;
    }
    if (event.change === 'closed' && noteGone(daemon, event.ferret, event.page))
      announce({ daemon, ferret: event.ferret, panel: BROWSER_PANEL, clear: true });
  };
}
