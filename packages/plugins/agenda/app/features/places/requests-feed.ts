/**
 * WHAT FEEDS THE REQUESTS GROUP, in one place: the machine's own list of open Requests (`requests: 'only'`), apart from the agenda items. The group,
 * the "Agenda" heading under it and the "All done" sentence all ask here, so changing where Requests come from changes this file only.
 */

import type { AskRow } from '../../../contract/index.ts';
import { useAskList } from '../../hooks/use-ask-list.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import type { AskList } from '../../lib/ask-store.ts';
import { parkedRequestsOf, REQUESTS_QUERY, requestsOf } from '../../lib/places.ts';

export interface RequestsFeed {
  readonly list: AskList;
  /** The Requests that wait on the owner, most urgent first. */
  readonly rows: readonly AskRow[];
  /** The ones he put off, the one coming back first. */
  readonly parked: readonly AskRow[];
  /** Whether nothing waits is KNOWN: a list that is not read yet, or only held, or could not be read, does not say so. */
  readonly clear: boolean;
  /** Reads the next page of the list, when more Requests wait behind what was read. */
  readonly more: () => void;
}

export const requestsFeedOf = ({ list, more }: { readonly list: AskList; readonly more: () => void }): RequestsFeed => {
  const rows = requestsOf(list.rows);
  return {
    list,
    rows,
    parked: parkedRequestsOf(list.rows),
    clear: rows.length === 0 && list.complete && !list.held && !list.failed,
    more,
  };
};

export const useRequestsFeed = (runtime: AgendaRuntime): RequestsFeed =>
  requestsFeedOf(useAskList(runtime, REQUESTS_QUERY, { names: false }));
