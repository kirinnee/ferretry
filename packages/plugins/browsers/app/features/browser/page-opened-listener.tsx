/**
 * THE APP-WIDE LISTENER for a page the agent opens (`shell.background`, once per paired machine at the frame root, so it runs on
 * every page: the ferrets list as well as a ferret's own page). It hears `browsers.page-changed` and hands it to
 * `page-announcements.ts`, which decides how the Browser panel of that ferret hears of it. It draws nothing.
 *
 * A PAGE A FERRET OPENS STAYS BEHIND (owner rule, 2026-12-22): quiet, a "new" mark on its tab until it is looked at. A page the
 * PERSON opens never comes through here: this event is the agent tool's, and the daemon moves the person's own screen for the
 * viewer that asked. The one exception is a question asked on open: that page is the way to the question, so it comes to the front.
 */

import { announcePanelReveal, type BackgroundViewProps } from '@ferretry/app';
import { useEffect } from 'react';
import { PageChanged } from '../../../contract/index.ts';
import { pageAnnouncements } from '../../lib/page-announcements.ts';

export function PageOpenedListener({ daemon, client }: BackgroundViewProps) {
  useEffect(() => client.subscribe(PageChanged, pageAnnouncements(daemon, announcePanelReveal)), [daemon, client]);
  return null;
}
