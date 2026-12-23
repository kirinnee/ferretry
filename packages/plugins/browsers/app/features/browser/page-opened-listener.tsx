/**
 * THE APP-WIDE LISTENER for a page the agent opens (`shell.background`, once per paired machine at the frame root, so it runs on
 * every page: the ferrets list as well as a ferret's own page). It hears `browsers.page-changed` and decides how the Browser panel
 * of that ferret hears of it. It draws nothing.
 *
 * A PAGE A FERRET OPENS STAYS BEHIND (owner rule, 2026-12-22): the announcement is QUIET. Nothing switches, nothing takes the
 * screen or the keyboard focus; the page's tab carries a "new" mark until it is looked at (`unseen-pages.ts`), and a ferret that
 * is not on screen gets its dot on the ferrets list. A page the PERSON opens never comes through here: this event is the agent
 * tool's, and the person's own screen is moved by the daemon for the viewer that asked.
 *
 * THE ONE EXCEPTION is a ferret that asks the person something on the page it just opened (`askOwner` on open): that page is the
 * way to the question, so it comes to the front as it always did (`ask-on-open.ts`). An `asked` on a page opened long ago is not
 * announced at all, as before: the tab already says "needs you" and the panel shows the question.
 */

import { announcePanelReveal, type BackgroundViewProps } from '@ferretry/app';
import { useEffect } from 'react';
import { PageChanged } from '../../../contract/index.ts';
import { askOnOpen } from '../../lib/ask-on-open.ts';
import { noteGone, noteOpened } from '../../lib/unseen-pages.ts';

/** The Browser panel's key (`plugin.id`), as the ferret page's workspace names it. */
const BROWSER_PANEL = 'browsers.browser';

export function PageOpenedListener({ daemon, client }: BackgroundViewProps) {
  useEffect(() => {
    const asks = askOnOpen();
    return client.subscribe(PageChanged, event => {
      if (event.change === 'opened') {
        asks.opened(event.ferret, event.page);
        noteOpened(daemon, event.ferret, event.page);
        announcePanelReveal({ daemon, ferret: event.ferret, panel: BROWSER_PANEL, page: event.page, quiet: true });
        return;
      }
      if (event.change === 'closed') {
        if (noteGone(daemon, event.ferret, event.page))
          announcePanelReveal({ daemon, ferret: event.ferret, panel: BROWSER_PANEL, clear: true });
        return;
      }
      if (event.change === 'asked' && asks.askedOnOpen(event.ferret, event.page))
        announcePanelReveal({ daemon, ferret: event.ferret, panel: BROWSER_PANEL, page: event.page });
    });
  }, [daemon, client]);
  return null;
}
