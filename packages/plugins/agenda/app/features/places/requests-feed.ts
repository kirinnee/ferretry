/**
 * WHAT FEEDS THE REQUESTS GROUP, in one place: the open Requests of the page's own read, and whether any waits. The group, the "Agenda"
 * heading under it, the next-item rule and the "All done" sentence all ask here, so changing where Requests come from changes this file only.
 */

import type { AskRow } from '../../../contract/index.ts';
import type { ShownAskList } from '../../hooks/use-ask-list.ts';
import { requestsOf } from '../../lib/places.ts';

/** The Requests that stand first in the Inbox, most urgent first. */
export const requestsFeed = (open: ShownAskList): readonly AskRow[] => requestsOf(open.list.rows);

/** Whether a Request waits on the owner (so the agenda below must not say "All done", nor cheer). */
export const requestWaits = (open: ShownAskList): boolean => requestsFeed(open).length > 0;
